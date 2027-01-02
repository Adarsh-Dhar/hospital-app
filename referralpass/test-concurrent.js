// Simultaneous-reservation test: N transfers compete for a single bed at the
// same instant. Exactly one accept may commit the hold; every other accept
// must fail and leave zero extra active holds behind.
//
// Needs the network app running with DATABASE_URL set, plus
// NETWORK_SESSION_SECRET (same as test-network.js).
//   node --env-file-if-exists=.env test-concurrent.js
//
// NETWORK_URLS (comma-separated) points at one or more app instances sharing
// the same database. With several URLs the simultaneous accepts are spread
// across processes, which exercises the cross-process agent-state lock —
// e.g. NETWORK_URLS=http://localhost:4003,http://localhost:4013
const assert = require('assert');
const crypto = require('crypto');

const NETS = (process.env.NETWORK_URLS || 'http://localhost:4003')
  .split(',').map(s => s.trim()).filter(Boolean);
const NET = NETS[0];
if (NETS.length > 1) console.log(`spreading racing accepts over ${NETS.length} instances: ${NETS.join(', ')}`);
const TEST_RUN_ID = process.env.TEST_RUN_ID || `run-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
const RACING = Number(process.env.RACING || 8);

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
// Accepts are the racing mutation: send each to a different instance when
// several are configured so two processes truly contend for one bed.
const apiOn = (net, org, c, path, body, method) => call(`${net}/api/orgs/${org}${path}`, c, body, method);
const ok = (r, what) => assert.equal(r.status, 200, `${what}: ${r.status} ${JSON.stringify(r.body)}`);

async function register(email, name, domain) {
  const r = await call(`${NET}/api/orgs`, cookie(email), {
    name, legalName: `${name} Pvt Ltd`,
    registrationNo: `R-${name}-${TEST_RUN_ID}`,
    city: 'Testville', domain,
    synthetic: true, testRunId: TEST_RUN_ID, createdBy: 'test-concurrent.js',
  });
  assert.equal(r.body.status, 'pending_verification');
  return r.body.id;
}

async function verify(id) {
  const r = await call(`${NET}/api/orgs/${id}/verify`, cookie('ops@example.com'), { decision: 'verify', reason: 'test fixture' });
  assert.equal(r.body.status, 'verified', JSON.stringify(r.body));
}

(async () => {
  // Receiver: one hospital with exactly one general ward bed.
  const dOwner = cookie('owner@delta.example');
  const dId = await register('owner@delta.example', 'Delta General', 'delta.example');
  const dUrl = `${NET}/h/${dId}`;
  await verify(dId);

  ok(await api(dId, dOwner, '/structure/bed-types', { label: 'Ward bed', category: 'general' }), 'bed type');
  ok(await api(dId, dOwner, '/structure/nodes', { parentId: null, type: 'campus', name: 'Delta Main' }), 'campus');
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
  ok(await api(dId, dOwner, '/structure/beds', { nodeId: unit.id, bedTypeId: bt.id, codes: ['D-G1'] }), 'one bed');
  ok(await api(dId, dOwner, '/structure/publish', {}), 'publish');
  const bedId = (await draft()).beds[0].id;
  ok(await api(dId, dOwner, `/beds/${bedId}/status`, { status: 'available' }, 'PATCH'), 'bed available');
  // Staffing: without shift rows the assessment stays unconfirmed and no
  // accept can commit. Cover both legacy windows.
  for (const s of ['day', 'night']) {
    ok(await api(dId, dOwner, '/ops', { action: 'shift.put', nodeId: unit.id, shift: s, nurses: 6, maxRatio: 4 }), `shift ${s}`);
  }

  // A hospital-wide clinician member so accepts need no bedId.
  const inv = await api(dId, dOwner, '/invitations', { email: 'clinician@delta.example', role: 'clinician' });
  ok(inv, 'invite clinician');
  const token = new URL(inv.body.link).searchParams.get('token');
  ok(await call(`${NET}/api/invitations/accept`, cookie('clinician@delta.example'), { token }), 'accept invite');
  const dClin = cookie('clinician@delta.example');

  // Referrer: a second verified org. It needs no structure — an unscoped
  // owner may send without naming a source unit.
  const aOwner = cookie('owner@epsilon.example');
  const aId = await register('owner@epsilon.example', 'Epsilon General', 'epsilon.example');
  const aUrl = `${NET}/h/${aId}`;
  await verify(aId);

  // Mutual partnership.
  ok(await api(aId, aOwner, '/config', { partners: [dUrl] }), 'epsilon adds delta');
  ok(await api(dId, dOwner, '/config', { partners: [aUrl] }), 'delta adds epsilon');

  // Fire RACING referral requests, then accept them all at the same instant.
  const requests = await Promise.all(
    Array.from({ length: RACING }, (_, i) =>
      api(aId, aOwner, '/transfers', {
        action: 'request', receiver: dUrl,
        patientRef: `SIM-RACE-${TEST_RUN_ID}-${i}`,
        service: 'general_medicine', bed: 'general', urgency: 'routine',
        consentRef: 'consent-sim', report: 'simulated racing referral',
      })),
  );
  const transferIds = [];
  for (const r of requests) {
    assert.equal(r.status, 200, `request failed: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.status, 'awaiting_clinician', `unexpected status: ${JSON.stringify(r.body)}`);
    transferIds.push(r.body.id);
  }

  const accepts = await Promise.all(
    transferIds.map((id, i) =>
      apiOn(NETS[i % NETS.length], dId, dClin, '/transfers', {
        action: 'accept', id, specialistConfirmed: true,
      })),
  );
  const won = accepts.filter(r => r.status === 200);
  const lost = accepts.filter(r => r.status !== 200);
  console.log(`accepts: ${won.length} succeeded, ${lost.length} rejected`);
  for (const r of lost) console.log(`  rejected: ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);

  assert.equal(won.length, 1, `exactly one reservation may win, got ${won.length}`);
  assert.equal(lost.length, RACING - 1, 'every loser must be rejected');

  // Exactly one active bed hold may exist for the single bed.
  const ops = await api(dId, dClin, '/ops?history=1');
  ok(ops, 'ops read');
  const liveBedHolds = (ops.body.holds || []).filter(h => h.kind === 'bed' && h.refId === bedId);
  assert.equal(liveBedHolds.length, 1, `expected 1 live bed hold, got ${liveBedHolds.length}`);
  const winner = liveBedHolds[0];
  assert.equal(winner.createdBy, 'clinician@delta.example', 'hold must record the accepting clinician');
  assert.equal(winner.confirmedBy, 'clinician@delta.example', 'hold must record who confirmed');
  console.log(`winner hold ${winner.id} on ${winner.refId} by ${winner.createdBy}`);

  // Release it and confirm released_by is recorded, then re-check capacity.
  // hold.release needs a live-ops role, so the hospital owner performs it.
  ok(await api(dId, dOwner, '/ops', { action: 'hold.release', id: winner.id }), 'manual release');
  const ops2 = await api(dId, dOwner, '/ops?history=1');
  const released = (ops2.body.holdHistory || []).find(h => h.id === winner.id);
  assert.equal(released?.releasedBy, 'owner@delta.example', 'release must record the actor');
  const liveAfter = (ops2.body.holds || []).filter(h => h.kind === 'bed' && h.refId === bedId);
  assert.equal(liveAfter.length, 0, 'released hold must free the bed');

  console.log('Simultaneous-reservation checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; }).finally(async () => {
  if (process.env.KEEP_TEST_ORGS === '1') {
    console.log(`Keeping test orgs (run ${TEST_RUN_ID}); clean up with: pnpm test:cleanup -- --run ${TEST_RUN_ID} --apply`);
    return;
  }
  const { spawnSync } = require('child_process');
  const r = spawnSync('node', ['--env-file-if-exists=.env', 'network/scripts/test-cleanup.mjs', '--run', TEST_RUN_ID, '--apply'], {
    cwd: __dirname, stdio: 'inherit',
  });
  if (r.status !== 0) console.error(`test cleanup for run ${TEST_RUN_ID} failed (exit ${r.status})`);
});
