// Hospital C: register, publish cardiology, receive a real request from Northstar.
// Needs the apps running with the .env values used by test.js plus
// NETWORK_SESSION_SECRET, PLATFORM_ADMINS=ops@example.com, EXTERNAL_PEERS and NETWORK_URL.
// Google sign-in is simulated by signing a session cookie with the local secret.
const assert = require('assert');
const crypto = require('crypto');

const NET = 'http://localhost:4003';
const NORTH = 'http://127.0.0.1:4001';
const cookie = email => {
  const p = Buffer.from(JSON.stringify({ username: email, role: 'user', exp: Date.now() + 3600e3 })).toString('base64url');
  return `rp_network_session=${p}.${crypto.createHmac('sha256', process.env.NETWORK_SESSION_SECRET).update(p).digest('base64url')}`;
};
const call = async (url, c, body) => {
  const r = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { cookie: c, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

(async () => {
  const owner = cookie('owner@hospital-c.example');
  const reg = await call(`${NET}/api/orgs`, owner, { name: 'Hospital C', legalName: 'Hospital C Pvt Ltd', registrationNo: 'R-1', city: 'Rourkela', domain: 'hospital-c.example' });
  const id = reg.body.id;
  const org = `${NET}/api/orgs/${id}`;
  assert.equal(reg.body.status, 'pending_verification');
  assert.equal((await fetch(`${NET}/h/${id}/.well-known/agent.json`)).status, 400, 'unverified must not publish');
  assert.equal((await call(`${org}/verify`, owner, {})).status, 403, 'owner cannot self-verify');
  assert.equal((await call(`${org}/verify`, cookie('ops@example.com'), {})).body.status, 'verified');
  await call(`${org}/config`, owner, { services: ['cardiology'], partners: [NORTH] });
  await call(`${org}/config`, owner, { member: { email: 'doc@hospital-c.example', roles: ['clinician', 'bed_manager'] } });
  assert.equal((await call(`${org}/transfers`, owner)).status, 403, 'admin must not read clinical data');

  const login = await fetch(`${NORTH}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'charge.nurse', password: 'northstar-demo-1' }) });
  const nurse = login.headers.get('set-cookie').split(';')[0];
  const url = `${NET}/h/${id}`;
  const base = { patientRef: 'SIM-C-1', approvedBy: 'Dr N', bed: 'icu', urgency: 'high', consentRef: 'C-1', report: 'synthetic', receiver: url };
  assert.equal((await call(`${NORTH}/api/request`, nurse, { ...base, service: 'trauma' })).status, 400, 'unpublished service refused');
  const sent = await call(`${NORTH}/api/request`, nurse, { ...base, service: 'cardiology' });
  assert.equal(sent.body.status, 'awaiting_clinician', JSON.stringify(sent.body));

  const doc = cookie('doc@hospital-c.example');
  await call(`${org}/transfers`, doc, { action: 'capacity', bed: 'icu', free: 2 });
  const ok = await call(`${org}/transfers`, doc, { action: 'accept', id: sent.body.id, specialistConfirmed: true });
  assert.equal(ok.body.status, 'accepted', JSON.stringify(ok.body));
  await new Promise(r => setTimeout(r, 7000));
  const state = await call(`${NORTH}/api/state`, nurse);
  const t = state.body.transfers.find(x => x.id === sent.body.id);
  assert.equal(t.status, 'accepted');
  assert.equal(t.receipt.authorisedBy, 'doc@hospital-c.example');
  console.log('Hospital C checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
