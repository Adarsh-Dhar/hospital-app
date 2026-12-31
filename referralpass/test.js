// End-to-end protocol test against the running Next.js apps.
// Starts nothing: run `node scripts/start-all.js` (or `pnpm dev` in each app)
// first, then `node test.js`. Uses the demo logins from .env.
const assert = require('assert');
const wait = ms => new Promise(r => setTimeout(r, ms));

const NORTH = 'http://127.0.0.1:4001';
const MERID = 'http://localhost:4002';

async function session(base, username, password) {
  const r = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert(r.ok, `login failed for ${username} at ${base}: ${r.status}`);
  return r.headers.get('set-cookie').split(';')[0];
}

const call = async (base, cookie, p, b) => {
  const r = await fetch(`${base}/api/${p}`, {
    method: b ? 'POST' : 'GET',
    headers: { cookie, 'content-type': 'application/json' },
    body: b && JSON.stringify(b),
  });
  return { ok: r.ok, status: r.status, ...(await r.json().catch(() => ({}))) };
};

const transfers = async (base, cookie) => (await call(base, cookie, 'state')).transfers || [];
const statusOf = async (base, cookie, id) =>
  (await transfers(base, cookie)).find(t => t.id === id)?.status;

(async () => {
  // Wait for both apps to come up (Next dev can be slow on first compile).
  for (let i = 0; i < 60; i++) {
    try {
      const [n, m] = await Promise.all([
        fetch(`${NORTH}/.well-known/agent.json`).then(r => r.ok),
        fetch(`${MERID}/.well-known/agent.json`).then(r => r.ok),
      ]);
      if (n && m) break;
    } catch {}
    if (i === 59) throw new Error('servers did not come up — run node scripts/start-all.js first');
    await wait(1000);
  }

  const nc = await session(NORTH, 'charge.nurse', 'northstar-demo-1');
  const mc = await session(MERID, 'dr.smith', 'meridian-demo-1');

  // Auth is actually enforced.
  assert.equal((await fetch(`${NORTH}/api/state`)).status, 401, 'northstar state must require login');
  assert.equal((await fetch(`${MERID}/api/state`)).status, 401, 'meridian state must require login');

  const req = {
    patientRef: `SIM-PAT-${Date.now().toString(36).toUpperCase()}`,
    approvedBy: 'Dr N', service: 'neurosurgery', bed: 'general', urgency: 'high',
    consentRef: '', report: '',
  };
  const decide = (id, action, x = {}) =>
    call(MERID, mc, 'decide', { id, action, clinician: 'Dr M', specialistConfirmed: true, reason: 'test', ...x });

  const { id } = await call(NORTH, nc, 'request', req);
  assert(id, 'request returned no id');
  await wait(3000);
  assert.equal(await statusOf(NORTH, nc, id), 'needs_info');

  // Missing info -> fill it -> awaiting clinician.
  await call(NORTH, nc, 'info', { id, consentRef: 'C-1', report: 'synthetic CT note' });
  await wait(3000);
  assert.equal(await statusOf(MERID, mc, id), 'awaiting_clinician');

  // Capacity gates acceptance: report zero free beds first (idempotent across runs).
  await call(MERID, mc, 'capacity', { bed: 'general', free: 0 });
  assert(!(await decide(id, 'accept')).ok, 'accept must fail without verified capacity');
  await call(MERID, mc, 'capacity', { bed: 'general', free: 50 });
  assert((await decide(id, 'accept')).ok);
  await wait(3000);
  assert.equal(await statusOf(NORTH, nc, id), 'accepted');

  // Depart, delay warning, revoke, re-accept, arrive, handover.
  const dp = await call(NORTH, nc, 'depart', { id, etaMinutes: 10 });
  assert(dp.ok, `depart failed: ${dp.error}`);
  const e = await call(NORTH, nc, 'eta', { id, etaMinutes: 65 });
  assert(e.warning, `expected delay warning, got ${JSON.stringify(e)}`);
  assert((await decide(id, 'revoke')).ok);
  await wait(3000);
  assert.equal(await statusOf(NORTH, nc, id), 'revoked');
  assert((await decide(id, 'accept')).ok);
  assert((await decide(id, 'arrive')).ok);
  assert((await decide(id, 'handover')).ok);
  await wait(3000);
  assert.equal(await statusOf(NORTH, nc, id), 'handed_over');

  const log = await call(MERID, mc, 'state');
  assert(log.auditIntact, 'meridian audit chain broken');
  assert(log.transfers.length >= 1);
  console.log('All checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
