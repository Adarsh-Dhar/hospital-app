// Multi-hospital onboarding test: two hospitals build different structures,
// refer patients to each other, and enforce scoping/validation rules.
// Needs the apps running with the .env values used by test.js plus
// NETWORK_SESSION_SECRET and PLATFORM_ADMINS=ops@example.com.
// Google sign-in is simulated by signing a session cookie with the local secret.
const assert = require('assert');

const NET = 'http://localhost:4003';
const cookie = email => {
  const p = Buffer.from(JSON.stringify({ username: email, role: 'user', exp: Date.now() + 3600e3 })).toString('base64url');
  return `rp_network_session=${p}.${crypto.createHmac('sha256', process.env.NETWORK_SESSION_SECRET).update(p).digest('base64url')}`;
};
const crypto = require('crypto');

const call = async (url, c, body, method) => {
  const r = await fetch(url, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { cookie: c, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const api = (org, c, path, body, method) => call(`${NET}/api/orgs/${org}${path}`, c, body, method);
const ok = (r, what) => assert.equal(r.status, 200, `${what}: ${r.status} ${JSON.stringify(r.body)}`);

async function register(email, name, domain) {
  const r = await call(`${NET}/api/orgs`, cookie(email), {
    name, legalName: `${name} Pvt Ltd`, registrationNo: `R-${name}`, city: 'Testville', domain,
  });
  assert.equal(r.body.status, 'pending_verification');
  return r.body.id;
}

async function verify(id) {
  const r = await call(`${NET}/api/orgs/${id}/verify`, cookie('ops@example.com'), { decision: 'verify', reason: 'licence and domain checked' });
  assert.equal(r.body.status, 'verified', JSON.stringify(r.body));
}

async function addNode(org, c, parentId, type, name, services = []) {
  const r = await api(org, c, '/structure/nodes', { parentId, type, name, serviceCodes: services });
  ok(r, `add node ${name}`);
  return r.body.node;
}

// Builds a nested structure: {type,name,services,kids,beds:[{code,type:'ICU bed'}]}
async function build(org, c, spec, bedTypes) {
  for (const bt of bedTypes) {
    const r = await api(org, c, '/structure/bed-types', { label: bt.label, category: bt.category });
    ok(r, `bed type ${bt.label}`);
  }
  const types = {};
  // bed type ids are needed for beds; fetch the draft
  const draft = async () => (await api(org, c, '/structure')).body.draft;
  const walk = async (parentId, node) => {
    const n = await addNode(org, c, parentId, node.type, node.name, node.services ?? []);
    for (const b of node.beds ?? []) {
      const d = await draft();
      const bt = d.bedTypes.find(t => t.label === b.type);
      const r = await api(org, c, '/structure/beds', { nodeId: n.id, bedTypeId: bt.id, codes: [b.code] });
      ok(r, `add bed ${b.code}`);
    }
    for (const k of node.kids ?? []) await walk(n.id, k);
    return n;
  };
  const root = await walk(null, spec);
  const p = await api(org, c, '/structure/publish', {});
  ok(p, 'publish');
  // New beds are unknown until staff confirm them.
  for (const b of (await draft()).beds)
    ok(await api(org, c, `/beds/${b.id}/status`, { status: 'available' }, 'PATCH'), 'confirm new bed');
  return { root, types };
}

async function invite(org, owner, email, role, nodeId) {
  const r = await api(org, owner, '/invitations', { email, role, nodeId });
  ok(r, `invite ${email}`);
  const token = new URL(r.body.link).searchParams.get('token');
  const acc = await call(`${NET}/api/invitations/accept`, cookie(email), { token });
  ok(acc, `accept invite ${email}`);
  return acc.body.orgId;
}

const findTransfer = async (org, c, id) =>
  ((await api(org, c, '/transfers')).body.transfers || []).find(t => t.id === id);

(async () => {
  // ---- Hospital A: cardiac centre -------------------------------------
  const aOwner = cookie('owner@alpha.example');
  const aId = await register('owner@alpha.example', 'Alpha General', 'alpha.example');
  const a = `${NET}/api/orgs/${aId}`;
  await verify(aId);
  const aStruct = await build(aId, aOwner, {
    type: 'campus', name: 'Alpha Main',
    kids: [
      { type: 'building', name: 'Block A', kids: [
        { type: 'floor', name: 'Ground', kids: [
          { type: 'department', name: 'Cardiology', services: ['cardiology'], kids: [
            { type: 'unit', name: 'Cardiac ICU', services: ['cardiology'], beds: [
              { code: 'A-ICU-1', type: 'ICU bed' }, { code: 'A-ICU-2', type: 'ICU bed' }] },
          ]},
          { type: 'department', name: 'General Medicine', services: ['general_medicine'], kids: [
            { type: 'ward', name: 'General Ward', kids: [
              { type: 'unit', name: 'General Unit', services: ['general_medicine'], beds: [
                { code: 'A-G1', type: 'Ward bed' }] },
            ]},
          ]},
        ]},
      ]},
    ],
  }, [{ label: 'ICU bed', category: 'icu' }, { label: 'Ward bed', category: 'general' }]);
  const aCardiac = aStruct.root; // campus; find unit ids from the draft
  const aDraft = (await api(aId, aOwner, '/structure')).body.draft;
  const aIcuUnit = aDraft.nodes.find(n => n.name === 'Cardiac ICU');
  const aGenUnit = aDraft.nodes.find(n => n.name === 'General Unit');

  // ---- Hospital B: neuro + emergency ----------------------------------
  const bOwner = cookie('owner@beta.example');
  const bId = await register('owner@beta.example', 'Beta Specialist', 'beta.example');
  const b = `${NET}/api/orgs/${bId}`;
  await verify(bId);
  await build(bId, bOwner, {
    type: 'campus', name: 'Beta Campus',
    kids: [
      { type: 'department', name: 'Neurosciences', services: ['neurosurgery'], kids: [
        { type: 'unit', name: 'Neuro High Care', services: ['neurosurgery'], beds: [
          { code: 'B-NC-1', type: 'Critical care' }] },
      ]},
      { type: 'department', name: 'Emergency', services: ['trauma'], kids: [
        { type: 'ward', name: 'Resus Ward', kids: [
          { type: 'unit', name: 'Resus', services: ['trauma'], beds: [
            { code: 'B-R-1', type: 'Resus bed' }, { code: 'B-R-2', type: 'Resus bed' }] },
        ]},
      ]},
    ],
  }, [{ label: 'Critical care', category: 'icu' }, { label: 'Resus bed', category: 'general' }]);
  const bDraft = (await api(bId, bOwner, '/structure')).body.draft;
  const bNeuroUnit = bDraft.nodes.find(n => n.name === 'Neuro High Care');
  const bResusUnit = bDraft.nodes.find(n => n.name === 'Resus');

  const aUrl = `${NET}/h/${aId}`;
  const bUrl = `${NET}/h/${bId}`;

  // ---- Validation rules -------------------------------------------------
  let r = await api(aId, aOwner, '/structure/nodes', { parentId: aIcuUnit.id, type: 'unit', name: 'Bad' });
  assert.equal(r.status, 400, 'unit under unit must fail');
  r = await api(aId, aOwner, '/structure/nodes', { parentId: aGenUnit.id, type: 'department', name: 'Bad' });
  assert.equal(r.status, 400, 'department under unit must fail');
  r = await api(aId, aOwner, `/structure/nodes/${aStruct.root.id}`, { parentId: aIcuUnit.id }, 'PATCH');
  assert.equal(r.status, 400, 'cycle must fail');
  const aIcuBed = aDraft.beds.find(bed => bed.code === 'A-ICU-1');
  r = await api(aId, aOwner, '/structure/beds', { nodeId: aIcuUnit.id, bedTypeId: aDraft.bedTypes[0].id, codes: ['A-ICU-1'] });
  assert.equal(r.status, 400, 'duplicate bed code must fail');

  // ---- Staff via invitations -------------------------------------------
  await invite(aId, aOwner, 'doc@alpha.example', 'clinician');
  await invite(bId, bOwner, 'doc@beta.example', 'clinician');
  await invite(bId, bOwner, 'bm@beta.example', 'bed_manager', bNeuroUnit.id);
  const docA = cookie('doc@alpha.example');
  const docB = cookie('doc@beta.example');
  const bmB = cookie('bm@beta.example');

  // Scoped bed manager: own unit yes, other unit no.
  const bNcBed = bDraft.beds.find(bed => bed.code === 'B-NC-1');
  const bResusBed = bDraft.beds.find(bed => bed.code === 'B-R-1');
  ok(await api(bId, bmB, `/beds/${bNcBed.id}/status`, { status: 'cleaning' }, 'PATCH'), 'scoped bed update');
  r = await api(bId, bmB, `/beds/${bResusBed.id}/status`, { status: 'cleaning' }, 'PATCH');
  assert.equal(r.status, 403, 'scoped bed manager must not touch another unit');
  ok(await api(bId, bmB, `/units/${bNeuroUnit.id}/confirm`, {}), 'confirm own unit');
  r = await api(bId, bmB, `/units/${bResusUnit.id}/confirm`, {});
  assert.equal(r.status, 403, 'scoped bed manager must not confirm another unit');
  // Restore the bed used by the referral below.
  ok(await api(bId, bmB, `/beds/${bNcBed.id}/status`, { status: 'available' }, 'PATCH'), 'restore bed');

  // ---- Cross-hospital isolation ----------------------------------------
  r = await api(bId, docA, '/transfers');
  assert.equal(r.status, 403, 'A clinician cannot read B transfers');
  r = await api(bId, docA, '/structure');
  assert.equal(r.status, 403, 'A clinician cannot read B structure');
  r = await api(bId, aOwner, '/structure/nodes', { parentId: null, type: 'campus', name: 'X' });
  assert.equal(r.status, 403, 'A owner cannot edit B structure');

  // ---- Partners must be mutual ------------------------------------------
  r = await api(aId, docA, '/transfers', {
    action: 'request', receiver: bUrl, patientRef: 'SIM-1', approvedBy: 'Dr A',
    service: 'neurosurgery', bed: 'icu', urgency: 'urgent', consentRef: 'C-1', report: 'synthetic',
  });
  assert.notEqual(r.status, 200, 'unapproved partner must be refused');
  ok(await api(aId, aOwner, '/config', { partners: [bUrl] }), 'A adds B');
  ok(await api(bId, bOwner, '/config', { partners: [aUrl] }), 'B adds A');

  // ---- Suspension blocks writes -----------------------------------------
  ok(await call(`${NET}/api/orgs/${bId}/verify`, cookie('ops@example.com'), { decision: 'suspend', reason: 'audit hold' }), 'suspend B');
  r = await api(bId, bOwner, '/config', { partners: [aUrl] });
  assert.equal(r.status, 403, 'suspended hospital cannot change config');
  ok(await call(`${NET}/api/orgs/${bId}/verify`, cookie('ops@example.com'), { decision: 'reinstate', reason: 'audit cleared' }), 'reinstate B');

  // ---- A -> B referral, single ICU bed ----------------------------------
  const req1 = await api(aId, docA, '/transfers', {
    action: 'request', receiver: bUrl, patientRef: 'SIM-A1', approvedBy: 'Dr A',
    service: 'neurosurgery', bed: 'icu', urgency: 'urgent', consentRef: 'C-1', report: 'synthetic',
  });
  assert.equal(req1.status, 200, JSON.stringify(req1.body));
  const t1 = req1.body;
  assert.equal(t1.status, 'awaiting_clinician', JSON.stringify(t1));
  assert.equal(t1.direction, 'out', 'outgoing transfers are marked');

  let bt1 = await findTransfer(bId, docB, t1.id);
  assert(bt1, 'B sees incoming transfer');
  assert.equal(bt1.status, 'awaiting_clinician');
  assert(bt1.unit, 'candidate unit recorded');

  ok(await api(bId, docB, '/transfers', { action: 'accept', id: t1.id, specialistConfirmed: true }), 'B accepts t1');
  bt1 = await findTransfer(bId, docB, t1.id);
  assert.equal(bt1.receipt.unit, 'Beta Campus / Neurosciences / Neuro High Care');
  assert.equal(bt1.destination.bedCode, 'B-NC-1');

  // Second referral cannot take the last bed.
  const req2 = await api(aId, docA, '/transfers', {
    action: 'request', receiver: bUrl, patientRef: 'SIM-A2', approvedBy: 'Dr A',
    service: 'neurosurgery', bed: 'icu', urgency: 'routine', consentRef: 'C-2', report: 'synthetic',
  });
  const t2 = req2.body;
  assert.equal(t2.status, 'awaiting_clinician', JSON.stringify(t2));
  r = await api(bId, docB, '/transfers', { action: 'accept', id: t2.id, specialistConfirmed: true });
  assert.equal(r.status, 400, 'last bed cannot be double-held');

  // Revoke frees the bed; the second referral can now be accepted.
  ok(await api(bId, docB, '/transfers', { action: 'revoke', id: t1.id, reason: 'bed needed elsewhere' }), 'revoke t1');
  ok(await api(bId, docB, '/transfers', { action: 'accept', id: t2.id, specialistConfirmed: true }), 'accept t2 after revoke');

  // ---- B -> A referral ---------------------------------------------------
  const req3 = await api(bId, docB, '/transfers', {
    action: 'request', receiver: aUrl, patientRef: 'SIM-B1', approvedBy: 'Dr B',
    service: 'cardiology', bed: 'icu', urgency: 'urgent', consentRef: 'C-3', report: 'synthetic',
  });
  assert.equal(req3.status, 200, JSON.stringify(req3.body));
  const t3 = req3.body;
  assert.equal(t3.status, 'awaiting_clinician', JSON.stringify(t3));
  ok(await api(aId, docA, '/transfers', { action: 'accept', id: t3.id, specialistConfirmed: true }), 'A accepts t3');
  const at3 = await findTransfer(aId, docA, t3.id);
  assert(['A-ICU-1', 'A-ICU-2'].includes(at3.destination.bedCode), 'A bed reserved');

  // ---- Restructure must not disturb the held bed -------------------------
  // Deactivating General Medicine is safe (no held beds).
  const genDept = aDraft.nodes.find(n => n.name === 'General Medicine');
  ok(await api(aId, aOwner, `/structure/nodes/${genDept.id}`, { active: false }, 'PATCH'), 'deactivate unrelated unit');
  const p1 = await api(aId, aOwner, '/structure/publish', {});
  ok(p1, 'publish v2');
  assert(p1.body.version >= 2);

  // Trying to deactivate the unit holding the accepted bed must fail.
  const cardiologyDept = aDraft.nodes.find(n => n.name === 'Cardiology');
  await api(aId, aOwner, `/structure/nodes/${cardiologyDept.id}`, { active: false }, 'PATCH');
  r = await api(aId, aOwner, '/structure/publish', {});
  assert.equal(r.status, 400, 'publish must refuse to remove a held bed');
  assert(/held/i.test(r.body.error), JSON.stringify(r.body));
  await api(aId, aOwner, `/structure/nodes/${cardiologyDept.id}`, { active: true }, 'PATCH');
  const p2 = await api(aId, aOwner, '/structure/publish', {});
  ok(p2, 'publish after restore');

  const at3after = await findTransfer(aId, docA, t3.id);
  assert.equal(at3after.destination.bedId, at3.destination.bedId, 'destination survives restructure');
  assert.equal(at3after.receipt.unit, at3.receipt.unit);

  console.log('Multi-hospital checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
