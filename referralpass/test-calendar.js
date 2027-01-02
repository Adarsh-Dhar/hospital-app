// Calendar OAuth integration test against a MOCK Google server.
//
// Starts a stub for oauth2.googleapis.com/token and
// www.googleapis.com/calendar/v3, plus a dedicated network instance on
// :4014 whose GOOGLE_TOKEN_URL / GOOGLE_CALENDAR_API point at the stub.
// Exercises the real routes end to end: connect -> callback -> list ->
// select -> freeBusy -> coordination calendar -> revoked-token handling.
//
//   node --env-file-if-exists=.env test-calendar.mjs
//
// Requires `next` build output in network/.next (pnpm build) and DATABASE_URL
// + NETWORK_SESSION_SECRET in .env, same as test-concurrent.js.
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 4014;
const MOCK_PORT = 4899;
const NET = `http://localhost:${PORT}`;
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const TEST_RUN_ID = `cal-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
const OWNER = 'owner@caltest.example';

// ---------------------------------------------------------------------------
// Mock Google: token endpoint + Calendar v3 REST surface.
const mockState = { revoked: false, requests: [] };
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    const u = new URL(req.url, MOCK);
    const send = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    mockState.requests.push(`${req.method} ${u.pathname}`);
    if (u.pathname === '/token' && req.method === 'POST') {
      const p = new URLSearchParams(body);
      if (mockState.revoked) return send(400, { error: 'invalid_grant' });
      if (p.get('grant_type') === 'authorization_code') {
        return send(200, {
          access_token: 'mock-access-1', refresh_token: 'mock-refresh-secret',
          scope: 'calendar-read calendar-write', expires_in: 3600,
        });
      }
      if (p.get('grant_type') === 'refresh_token') {
        assert.equal(p.get('refresh_token'), 'mock-refresh-secret', 'stored refresh token must round-trip');
        return send(200, { access_token: 'mock-access-2', scope: 'calendar-read calendar-write', expires_in: 3600 });
      }
      return send(400, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/calendar/v3/users/me/calendarList') {
      return send(200, { items: [
        { id: 'primary', summary: 'Owner primary' },
        { id: 'work@example.com', summary: 'Work calendar' },
      ] });
    }
    if (u.pathname === '/calendar/v3/freeBusy') {
      return send(200, { calendars: { primary: { busy: [{ start: '2027-01-02T10:00:00Z', end: '2027-01-02T11:00:00Z' }] } } });
    }
    if (u.pathname === '/calendar/v3/calendars' && req.method === 'POST') {
      return send(200, { id: 'coord-cal-1', summary: 'ReferralPass coordination' });
    }
    const ev = u.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events$/);
    if (ev && req.method === 'POST') return send(200, { id: 'evt-1', calendarId: decodeURIComponent(ev[1]) });
    return send(404, { error: 'not_mocked', path: u.pathname });
  });
});

// ---------------------------------------------------------------------------
const cookie = email => {
  const p = Buffer.from(JSON.stringify({ username: email, role: 'user', exp: Date.now() + 3600e3 })).toString('base64url');
  return `rp_network_session=${p}.${crypto.createHmac('sha256', process.env.NETWORK_SESSION_SECRET).update(p).digest('base64url')}`;
};
const C = cookie(OWNER);
const OPS = cookie('ops@example.com');

const call = async (p, body, method, redir = false, sess = C) => {
  const r = await fetch(`${NET}${p}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { cookie: sess, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
    redirect: redir ? 'manual' : 'follow',
  });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch { /* redirect or empty */ }
  return { status: r.status, headers: r.headers, body: json, text };
};
const ok = (r, what) => assert.equal(r.status, 200, `${what}: ${r.status} ${r.text.slice(0, 200)}`);

async function registerOrg() {
  const r = await call('/api/orgs', {
    name: 'Calendar Test General', legalName: 'Calendar Test General Pvt Ltd',
    registrationNo: `R-CAL-${TEST_RUN_ID}`, city: 'Testville', domain: 'caltest.example',
    synthetic: true, testRunId: TEST_RUN_ID, createdBy: 'test-calendar.js',
  });
  assert.equal(r.body.status, 'pending_verification', JSON.stringify(r.body));
  const id = r.body.id;
  const v = await call(`/api/orgs/${id}/verify`, { decision: 'verify', reason: 'calendar test fixture' }, 'POST', false, OPS);
  assert.equal(v.body.status, 'verified', JSON.stringify(v.body));
  return id;
}

// Drive the real OAuth flow: ?connect redirects to Google with a sealed state;
// we extract the state and hit the callback ourselves with a mock code.
async function connect(orgId) {
  const r = await call(`/api/orgs/${orgId}/calendar?connect`, null, 'GET', true);
  assert.equal(r.status, 302, `connect should redirect, got ${r.status}`);
  const loc = r.headers.get('location') ?? '';
  const state = new URL(loc).searchParams.get('state');
  assert(state, 'connect redirect must carry OAuth state');
  const cb = await call(`/api/calendar/callback?code=mock-code&state=${encodeURIComponent(state)}`, null, 'GET', true);
  assert.equal(cb.status, 302, `callback should redirect back, got ${cb.status} ${cb.text.slice(0, 200)}`);
  assert((cb.headers.get('location') ?? '').includes(`/h/${orgId}`), 'callback must return to the hospital');
}

const waitFor = async (fn, what, tries = 60) => {
  for (let i = 0; i < tries; i++) {
    const v = await fn();
    if (v) return v;
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${what}`);
};

(async () => {
  await new Promise(r => mock.listen(MOCK_PORT, '127.0.0.1', r));

  // Dedicated app instance with Google endpoints pointed at the mock.
  const env = {
    ...process.env,
    GOOGLE_TOKEN_URL: `${MOCK}/token`,
    GOOGLE_CALENDAR_API: `${MOCK}/calendar/v3`,
    GOOGLE_CLIENT_ID: 'mock-client-id',
    GOOGLE_CLIENT_SECRET: 'mock-client-secret',
    TOKEN_KEY: crypto.randomBytes(32).toString('base64'),
  };
  const srv = spawn('pnpm', ['exec', 'next', 'start', '-p', String(PORT)], {
    cwd: path.join(__dirname, 'network'),
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', d => process.env.CAL_DEBUG && process.stderr.write(d));
  try {
    await waitFor(async () => {
      try { return (await fetch(`http://localhost:${PORT}/`)).ok; } catch { return false; }
    }, 'app on :4014');

    const orgId = await registerOrg();
    console.log(`org ${orgId}`);

    // 1. OAuth connect + callback.
    await connect(orgId);
    console.log('oauth connect + callback ok');

    // 2. Calendar list comes from the mock and carries diagnostics.
    const list = await call(`/api/orgs/${orgId}/calendar`);
    ok(list, 'list calendars');
    assert.equal(list.body.items.length, 2, 'mock calendar list');
    assert.equal(list.body.connection?.email, OWNER, 'connection must record the account');
    assert(list.body.connection?.lastRefreshAt, 'token refresh must be recorded'); // hmm: list uses stored refresh -> refresh happens inside call()
    assert(list.body.connection?.scopes, 'granted scopes must be recorded');
    console.log('calendar list + diagnostics ok');

    // 3. Select calendars; coordination calendar is created via the mock.
    ok(await call(`/api/orgs/${orgId}/calendar`, { availability: ['primary', 'work@example.com'] }), 'save selection');
    const after = await call(`/api/orgs/${orgId}/calendar`);
    assert(after.body.connection?.calendars?.includes('primary'), 'selected calendars persisted on the connection');
    assert(mockState.requests.some(r => r === 'POST /calendar/v3/calendars'), 'coordination calendar must be created');
    console.log('calendar selection + coordination calendar ok');

    // 4. FreeBusy works and is recorded.
    const fb = await call(`/api/orgs/${orgId}/calendar?availability`);
    ok(fb, 'freeBusy');
    assert(fb.body.calendars?.primary?.busy?.length === 1, 'freeBusy payload');
    const fbDiag = await call(`/api/orgs/${orgId}/calendar`);
    assert(fbDiag.body.connection?.lastFreeBusyAt, 'freeBusy success must be recorded');
    assert(!fbDiag.body.connection?.lastError, 'no error expected while healthy');
    console.log('freeBusy + diagnostics ok');

    // 5. Refresh token must be stored sealed, never plaintext.
    const { createRequire } = require('module');
    const pg = createRequire(path.join(__dirname, 'network', 'package.json'))('pg');
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    const { rows } = await client.query(
      'SELECT sealed_refresh_token, scopes, last_refresh_at, last_freebusy_at, last_error FROM calendar_connections WHERE org_id = $1',
      [orgId],
    );
    await client.end();
    assert.equal(rows.length, 1, 'one google connection row');
    assert(rows[0].sealed_refresh_token && !rows[0].sealed_refresh_token.includes('mock-refresh-secret'),
      'refresh token must be sealed at rest');
    assert(rows[0].scopes && rows[0].last_refresh_at && rows[0].last_freebusy_at, 'diagnostic columns populated');
    console.log('sealed token + diagnostics columns ok');

    // 6. Revoked token: Google rejects the refresh, error is surfaced and
    // recorded; the connection recovers when the token works again.
    mockState.revoked = true;
    const bad = await call(`/api/orgs/${orgId}/calendar`);
    assert.equal(bad.status, 200, 'calendar GET should degrade, not 500');
    assert(bad.body.error, 'revoked token must surface an error');
    const badDiag = bad.body.connection;
    assert(badDiag?.lastError, 'lastError must record the failure');
    mockState.revoked = false;
    const good = await call(`/api/orgs/${orgId}/calendar`);
    assert.equal(good.body.items.length, 2, 'connection must recover after revoke is lifted');
    assert(!good.body.connection?.lastError, 'lastError must clear after a successful call');
    console.log('revoked-token handling ok');

    // 7. Reconnect (re-auth) still works and refreshes the stored token.
    await connect(orgId);
    const relist = await call(`/api/orgs/${orgId}/calendar`);
    ok(relist, 'reconnect then list');
    assert.equal(relist.body.items.length, 2);
    console.log('reconnect ok');

    console.log('Calendar OAuth checks passed');
  } finally {
    srv.kill('SIGTERM');
    mock.close();
    const { spawnSync } = require('child_process');
    spawnSync('node', ['--env-file-if-exists=.env', 'network/scripts/test-cleanup.mjs', '--run', TEST_RUN_ID, '--apply'], {
      cwd: __dirname, stdio: 'inherit',
    });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
