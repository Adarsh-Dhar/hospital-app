// Restart-persistence test: a transfer left awaiting clinician approval must
// survive a full application restart — same id, status and audit chain on
// BOTH hospitals — and the post-restart accept must still commit exactly one
// bed hold with correct actor attribution.
//
//   node --env-file-if-exists=.env test-restart.js
//
// Uses the network app on :4003 (NETWORK_URLS for the state reads). Orgs are
// synthetic and cleaned up unless KEEP_TEST_ORGS=1.
const assert = require('assert');
const crypto = require('crypto');
const path = require('path');

const NETS = (process.env.NETWORK_URLS || 'http://localhost:4003')
  .split(',').map(s => s.trim()).filter(Boolean);
const NET = NETS[0];
const TEST_RUN_ID = process.env.TEST_RUN_ID || `rst-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

const cookie = email => {
  const p = Buffer.from(JSON.stringify({ username: email, role: 'user', exp: Date.now() + 3600e3 })).toString('base64url');
  return `rp_network_session=${p}.${crypto.createHmac('sha256', process.env.NETWORK_SESSION_SECRET).update(p).digest('base64url')}`;
};

const call = async (url, c, body, method) => {
  const r = await fetch(url, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { cookie: c, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const api = (org, c, path, body, method) => call(`${NET}/api/orgs/${org}${path}`, c, body, method);
const apiOn = (net, org, c, path, body, method) => call(`${net}/api/orgs/${org}${path}`, c, body, method);
const ok = (r, what) => assert.equal(r.status, 200, `${what}: ${r.status} ${JSON.stringify(r.body)}`);

async function register(email, name, domain) {
  const r = await call(`${NET}/api/orgs`, cookie(email), {
    name, legalName: `${name} Pvt Ltd`,
    registrationNo: `R-${name}-${TEST_RUN_ID}`,
    city: 'Testville', domain,
    synthetic: true, testRunId: TEST_RUN_ID, createdBy: 'test-restart.js',
  });
  assert.equal(r.body.status, 'pending_verification');
  return r.body.id;
}

async function verify(id) {
  const r = await call(`${NET}/api/orgs/${id}/verify`, cookie('ops@example.com'), { decision: 'verify', reason: 'restart test fixture' });
  assert.equal(r.body.status, 'verified', JSON.stringify(r.body));
}

const transfersOf = async (net, org, c) => {
  const r = await apiOn(net, org, c, '/transfers');
  ok(r, `transfers read on ${net}`);
  return [...(r.body.transfers || []), ...((r.body.outgoing && r.body.outgoing.transfers) || [])];
};

(async () => {
  // Receiver with one bed + staffing, referrer partner — same fixture shape
  // as test-concurrent.js.
  const dOwner = cookie('owner@rdelta.example');
  const dId = await register('owner@rdelta.example', 'Restart Delta', 'rdelta.example');
  const dUrl = `${NET}/h/${dId}`;
  await verify(dId);

  ok(await api(dId, dOwner, '/structure/bed-types', { label: 'Ward bed', category: 'general' }), 'bed type');
  ok(await api(dId, dOwner, '/structure/nodes', { parentId: null, type: 'campus', name: 'Restart Main' }), 'campus');
  let draft = async () => (await api(dId, dOwner, '/structure')).body.draft;
  let d0 = await draft();
  const campus = d0.nodes.find(n => n.type === 'campus');
  ok(await api(dId, dOwner, '/structure/nodes', { parentId: campus.id, type: 'department', name: 'General Medicine', serviceCodes: ['general_medicine'] }), 'dept');
  let d1 = await draft();
  const dept = d1.nodes.find(n => n.type === 'department');
  ok(await api(dId, dOwner, '/structure/nodes', { parentId: dept.id, type: 'unit', name: 'General Unit', serviceCodes: ['general_medicine'] }), 'unit');
  let d2 = await draft();
  const unit = d2.nodes.find(n => n.type === 'unit');
  const bt = d2.bedTypes.find(t => t.label === 'Ward bed');
  ok(await api(dId, dOwner, '/structure/beds', { nodeId: unit.id, bedTypeId: bt.id, codes: ['R-D1'] }), 'one bed');
  ok(await api(dId, dOwner, '/structure/publish', {}), 'publish');
  const bedId = (await draft()).beds[0].id;
  ok(await api(dId, dOwner, `/beds/${bedId}/status`, { status: 'available' }, 'PATCH'), 'bed available');
  for (const s of ['day', 'night']) {
    ok(await api(dId, dOwner, '/ops', { action: 'shift.put', nodeId: unit.id, shift: s, nurses: 6, maxRatio: 4 }), `shift ${s}`);
  }
  const inv = await api(dId, dOwner, '/invitations', { email: 'clinician@rdelta.example', role: 'clinician' });
  ok(inv, 'invite clinician');
  const token = new URL(inv.body.link).searchParams.get('token');
  ok(await call(`${NET}/api/invitations/accept`, cookie('clinician@rdelta.example'), { token }), 'accept invite');
  const dClin = cookie('clinician@rdelta.example');

  const aOwner = cookie('owner@repsilon.example');
  const aId = await register('owner@repsilon.example', 'Restart Epsilon', 'repsilon.example');
  const aUrl = `${NET}/h/${aId}`;
  await verify(aId);
  ok(await api(aId, aOwner, '/config', { partners: [dUrl] }), 'epsilon adds delta');
  ok(await api(dId, dOwner, '/config', { partners: [aUrl] }), 'delta adds epsilon');

  // One referral, left awaiting clinician approval.
  const req = await api(aId, aOwner, '/transfers', {
    action: 'request', receiver: dUrl,
    patientRef: `SIM-RESTART-${TEST_RUN_ID}`,
    service: 'general_medicine', bed: 'general', urgency: 'routine',
    consentRef: 'consent-sim', report: 'restart persistence check',
  });
  ok(req, 'request transfer');
  assert.equal(req.body.status, 'awaiting_clinician', JSON.stringify(req.body));
  const tid = req.body.id;
  console.log(`transfer ${tid} awaiting approval on ${dId} <- ${aId}`);

  // >>> OPERATOR ACTION REQUIRED HERE: restart BOTH app instances <<<
  // The script first waits until the servers are actually unreachable, then
  // until the transfer reappears — a "restart" that never happens fails.
  console.log('RESTART THE APP SERVERS NOW. Waiting for outage, then state survival…');
  const deadline = Date.now() + 10 * 60e3;
  let sawDown = false;
  let sender, receiver;
  for (;;) {
    let up = true;
    try {
      sender = await transfersOf(NETS[0], aId, aOwner);
      receiver = await transfersOf(NETS[0], dId, dClin);
    } catch { up = false; }
    if (!up) sawDown = true;
    else if (sawDown) {
      const st = sender.find(t => t.id === tid)?.status;
      const rt = (receiver.find(t => t.id === tid) ?? receiver.find(t => t.transferId === tid))?.status;
      if (st === 'awaiting_clinician' && rt === 'awaiting_clinician') break;
    }
    if (Date.now() > deadline) {
      throw new Error(sawDown
        ? 'transfer did not survive restart within 10 minutes'
        : 'servers never went down — restart was not performed');
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  console.log('state survived restart on both hospitals');

  // Audit chain must still verify after the restart.
  const auditCheck = await api(dId, dClin, '/transfers');
  ok(auditCheck, 'audit read');
  assert.equal(auditCheck.body.auditIntact, true, 'audit chain must remain intact after restart');
  console.log('audit chain intact');

  // Accept after restart: exactly one hold, correct actor.
  const acc = await apiOn(NETS[0], dId, dClin, '/transfers', { action: 'accept', id: tid, specialistConfirmed: true });
  ok(acc, 'accept after restart');
  assert.equal(acc.body.status, 'accepted', JSON.stringify(acc.body));

  const ops = await api(dId, dClin, '/ops?history=1');
  ok(ops, 'ops read');
  const live = (ops.body.holds || []).filter(h => h.kind === 'bed' && h.transferId === tid);
  assert.equal(live.length, 1, `expected 1 live hold for ${tid}, got ${live.length}`);
  assert.equal(live[0].createdBy, 'clinician@rdelta.example', 'hold actor attribution');
  assert.equal(live[0].confirmedBy, 'clinician@rdelta.example', 'hold confirmed by');
  console.log(`post-restart hold ${live[0].id} by ${live[0].createdBy} — audit + reservation intact`);

  // Hold expiry: age the winner's hold past expires_at directly in Postgres
  // (HOLD_MS is 7 days, too long to wait), then prove the bed is reservable
  // again — the lazy expiry inside reserveHolds must release it.
  const { createRequire } = require('module');
  const pg = createRequire(path.join(__dirname, 'network', 'package.json'))('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const upd = await client.query(
    'UPDATE holds SET expires_at = $1 WHERE org_id = $2 AND id = $3',
    [Date.now() - 1000, dId, live[0].id],
  );
  await client.end();
  assert.equal(upd.rowCount, 1, 'hold expiry updated');

  const req2 = await api(aId, aOwner, '/transfers', {
    action: 'request', receiver: dUrl,
    patientRef: `SIM-RESTART2-${TEST_RUN_ID}`,
    service: 'general_medicine', bed: 'general', urgency: 'routine',
    consentRef: 'consent-sim', report: 'post-expiry reservation',
  });
  ok(req2, 'second request');
  const acc2 = await api(dId, dClin, '/transfers', { action: 'accept', id: req2.body.id, specialistConfirmed: true });
  ok(acc2, 'accept after hold expiry');
  const ops2 = await api(dId, dClin, '/ops?history=1');
  const live2 = (ops2.body.holds || []).filter(h => h.kind === 'bed' && h.refId === bedId);
  assert.equal(live2.length, 1, 'expired hold must free the bed for exactly one new hold');
  assert.equal(live2[0].transferId, req2.body.id, 'new hold belongs to the second transfer');
  console.log('hold expiry + reuse ok');

  console.log('Restart-persistence checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => {
  if (process.env.KEEP_TEST_ORGS === '1') {
    console.log(`Keeping test orgs (run ${TEST_RUN_ID})`);
    return;
  }
  const { spawnSync } = require('child_process');
  spawnSync('node', ['--env-file-if-exists=.env', 'network/scripts/test-cleanup.mjs', '--run', TEST_RUN_ID, '--apply'], {
    cwd: __dirname, stdio: 'inherit',
  });
});
