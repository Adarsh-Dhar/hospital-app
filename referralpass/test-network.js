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
    name, legalName: `${name} Pvt Ltd`, registrationNo: `R-${name}-${Math.random().toString(36).slice(2, 10)}`, city: 'Testville', domain,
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

  // ================= Hospital C: operational architecture ================
  // Covers fix items 1-12: resource requirements, single-unit holds, holds
  // surviving arrival, atomic reassignment, ops scoping, bed-manager live
  // state, overnight hours, local catalogue codes, real staff, hospital-wide
  // teams, nurse ratios and scoped staleness.
  {
  const cOwner = cookie('owner@gamma.example');
  const cId = await register('owner@gamma.example', 'Gamma Care', 'gamma.example');
  const c = `${NET}/api/orgs/${cId}`;
  await verify(cId);
  const ops = (body, ck = cOwner) => api(cId, ck, '/ops', body);

  // ---- Item 8: local catalogue codes ------------------------------------
  ok(await ops({ action: 'catalogue.put', code: 'cardiac-stepdown', kind: 'service', label: 'Cardiac stepdown', parent: 'cardiology' }), 'catalogue service');
  ok(await ops({ action: 'catalogue.put', code: 'stepdown', kind: 'bed_category', label: 'Stepdown', parent: 'hdu' }), 'catalogue bed category');
  ok(await ops({ action: 'catalogue.put', code: 'mri', kind: 'resource_type', label: 'MRI suite', parent: 'imaging' }), 'catalogue resource type');
  r = await ops({ action: 'catalogue.put', code: 'bad', kind: 'service', label: 'Bad', parent: 'icu' });
  assert.equal(r.status, 400, 'service parent must be a service code');
  r = await api(cId, cOwner, '/structure/nodes', { parentId: null, type: 'campus', name: 'X', serviceCodes: ['local:ghost'] });
  assert.equal(r.status, 400, 'unknown local service rejected');

  const mkBedType = async (label, category) => {
    const rr = await api(cId, cOwner, '/structure/bed-types', { label, category });
    ok(rr, `bed type ${label}`);
  };
  await mkBedType('ICU bed', 'icu');
  await mkBedType('Stepdown bed', 'local:stepdown');
  await mkBedType('Ward bed', 'general');

  const cDraft = async () => (await api(cId, cOwner, '/structure')).body.draft;
  const bt = async label => (await cDraft()).bedTypes.find(t => t.label === label);
  const addUnit = async (parentId, name, services = []) => {
    const rr = await api(cId, cOwner, '/structure/nodes', { parentId, type: 'unit', name, serviceCodes: services });
    ok(rr, `unit ${name}`);
    return rr.body.node;
  };
  const addBedsTo = async (nodeId, typeLabel, codes) => {
    const rr = await api(cId, cOwner, '/structure/beds', { nodeId, bedTypeId: (await bt(typeLabel)).id, codes });
    ok(rr, `beds ${codes}`);
  };
  const addRes = async (nodeId, body) => {
    const rr = await api(cId, cOwner, '/structure/resources', { nodeId, ...body });
    ok(rr, `resource ${body.label}`);
    return rr.body.resource;
  };
  const addOff = async (nodeId, body) => {
    const rr = await api(cId, cOwner, '/structure/offerings', { nodeId, ...body });
    ok(rr, `offering ${body.service}`);
    return rr.body.offering;
  };

  const campus = (await api(cId, cOwner, '/structure/nodes', { parentId: null, type: 'campus', name: 'Gamma Campus' })).body.node;
  const dept = (await api(cId, cOwner, '/structure/nodes', { parentId: campus.id, type: 'department', name: 'Cardiac Sciences', serviceCodes: ['local:cardiac-stepdown'] })).body.node;

  const icu = await addUnit(dept.id, 'Cardiac ICU');
  await addBedsTo(icu.id, 'ICU bed', ['G-ICU-1', 'G-ICU-2']);
  const ventA = await addRes(icu.id, { kind: 'other', label: 'Vent pool A', type: 'ventilator', mode: 'quantity', quantity: 2, capacity: 2 });
  const ventB = await addRes(icu.id, { kind: 'other', label: 'Vent pool B', type: 'ventilator', mode: 'quantity', quantity: 2, capacity: 2 });
  const theatre = await addRes(icu.id, { kind: 'theatre', label: 'Theatre 1', type: 'theatre', mode: 'session' });
  // Item 1: resource kinds and local resource types are valid requirements.
  await addOff(icu.id, { service: 'local:cardiac-stepdown', needsResources: ['theatre', 'ventilator'] });

  const stepdown = await addUnit(dept.id, 'Stepdown Unit');
  await addBedsTo(stepdown.id, 'Stepdown bed', ['G-SD-1']);
  await addOff(stepdown.id, { service: 'local:cardiac-stepdown', needsTeam: 'cardiology' });

  const ratio = await addUnit(dept.id, 'Ratio Unit');
  await addBedsTo(ratio.id, 'Ward bed', ['G-R-1', 'G-R-2']);
  await addOff(ratio.id, { service: 'general_surgery' });
  const pharmacy = await addRes(ratio.id, { kind: 'pharmacy', label: 'Pharmacy', type: 'pharmacy', mode: 'quantity', quantity: 5, capacity: 5 });

  const general = await addUnit(dept.id, 'General Unit');
  await addBedsTo(general.id, 'Ward bed', ['G-G-1']);
  // Item 7: overnight windows are valid; zero-length windows are not.
  await addOff(general.id, { service: 'general_medicine', hours: { days: [0, 1, 2, 3, 4, 5, 6], open: 1320, close: 360 } });
  r = await api(cId, cOwner, '/structure/offerings', { nodeId: general.id, service: 'general_medicine', hours: { days: [1], open: 600, close: 600 } });
  assert.equal(r.status, 400, 'zero-length hours rejected');

  const imaging = await addUnit(dept.id, 'Imaging Unit');
  await addRes(imaging.id, { kind: 'imaging', label: 'MRI', type: 'local:mri', mode: 'quantity', quantity: 1, capacity: 1 });
  await addOff(imaging.id, { service: 'radiology', needsResources: ['local:mri'] });

  const pub = await api(cId, cOwner, '/structure/publish', {});
  ok(pub, 'publish with local codes and resource requirements');
  assert(pub.body.services.includes('cardiology'), 'local service resolves to parent');
  assert(!pub.body.services.some(s => s.startsWith('local:')), 'no local codes leak to partners');
  const cDraftNow = await cDraft();
  assert(cDraftNow.nodes.find(n => n.name === 'Cardiac Sciences').serviceCodes.includes('local:cardiac-stepdown'), 'draft keeps local service code');
  assert(cDraftNow.bedTypes.find(t => t.label === 'Stepdown bed').category === 'local:stepdown', 'draft keeps local bed category');

  for (const b of cDraftNow.beds)
    ok(await api(cId, cOwner, `/beds/${b.id}/status`, { status: 'available' }, 'PATCH'), 'confirm bed');
  const setRes = (resourceId, status, usable) => ops({ action: 'resource-state', resourceId, status, usable });
  ok(await setRes(theatre.id, 'open'), 'theatre open');
  ok(await setRes(ventA.id, 'usable', 2), 'vent A usable');
  ok(await setRes(ventB.id, 'usable', 2), 'vent B usable');
  ok(await setRes(pharmacy.id, 'available', 5), 'pharmacy state');

  await invite(cId, cOwner, 'doc@gamma.example', 'clinician');
  await invite(cId, cOwner, 'sm@gamma.example', 'structure_manager', icu.id);
  await invite(cId, cOwner, 'bm@gamma.example', 'bed_manager', icu.id);
  const docC = cookie('doc@gamma.example');
  const smC = cookie('sm@gamma.example');
  const bmC = cookie('bm@gamma.example');

  const cUrl = `${NET}/h/${cId}`;
  ok(await api(aId, aOwner, '/config', { partners: [bUrl, cUrl] }), 'A adds C');
  ok(await api(cId, cOwner, '/config', { partners: [aUrl] }), 'C adds A');

  // ---- Item 9: staff must be real members -------------------------------
  r = await ops({ action: 'team.put', id: 'tm-bad', specialty: 'x', nodeIds: [], members: ['ghost@nowhere.example'] });
  assert.equal(r.status, 400, 'non-member rejected');
  r = await ops({ action: 'oncall.put', id: 'oc-bad', teamId: 'missing', member: 'doc@gamma.example', fromAt: Date.now(), toAt: Date.now() + 3600e3 });
  assert.equal(r.status, 400, 'missing team rejected');
  ok(await ops({ action: 'team.put', id: 'tm-card', specialty: 'cardiology', nodeIds: [], members: ['doc@gamma.example'] }), 'hospital-wide team');
  r = await ops({ action: 'oncall.put', id: 'oc-bad2', teamId: 'tm-card', member: 'owner@gamma.example', fromAt: Date.now(), toAt: Date.now() + 3600e3 });
  assert.equal(r.status, 400, 'on-call outside team rejected');
  ok(await ops({ action: 'oncall.put', id: 'oc-card', teamId: 'tm-card', member: 'doc@gamma.example', fromAt: Date.now() - 3600e3, toAt: Date.now() + 86400e3 }), 'on-call entry');

  // ---- Item 5: unit limits on operations --------------------------------
  r = await ops({ action: 'team.put', id: 'tm-sm', specialty: 'x', nodeIds: [general.id], members: ['doc@gamma.example'] }, smC);
  assert.equal(r.status, 403, 'unit manager cannot create team outside unit');
  r = await ops({ action: 'team.put', id: 'tm-sm2', specialty: 'x', nodeIds: [], members: ['doc@gamma.example'] }, smC);
  assert.equal(r.status, 403, 'unit manager cannot create hospital-wide team');
  ok(await ops({ action: 'team.put', id: 'tm-sm', specialty: 'x', nodeIds: [icu.id], members: ['doc@gamma.example'] }, smC), 'team inside own unit');
  r = await ops({ action: 'catalogue.put', code: 'x', kind: 'service', label: 'x', parent: 'cardiology' }, smC);
  assert.equal(r.status, 403, 'unit manager cannot touch catalogue');
  r = await ops({ action: 'shift.put', nodeId: general.id, shift: 'day', nurses: 5, maxRatio: 4 }, smC);
  assert.equal(r.status, 403, 'shift outside unit denied');
  ok(await ops({ action: 'shift.put', nodeId: icu.id, shift: 'day', nurses: 9, maxRatio: 10 }, smC), 'shift inside unit');
  ok(await ops({ action: 'shift.put', nodeId: icu.id, shift: 'night', nurses: 9, maxRatio: 10 }, smC), 'night shift inside unit');
  ok(await ops({ action: 'team.put', id: 'tm-gen', specialty: 'x', nodeIds: [general.id], members: ['doc@gamma.example'] }), 'owner team on general unit');
  r = await ops({ action: 'team.delete', id: 'tm-gen' }, smC);
  assert.equal(r.status, 403, 'cannot delete team outside unit');
  ok(await ops({ action: 'team.delete', id: 'tm-gen' }), 'owner deletes team');

  // ---- Item 6: bed managers can set live resource state in their unit ---
  ok(await ops({ action: 'resource-state', resourceId: theatre.id, status: 'open' }, bmC), 'bed manager sets own theatre');
  r = await ops({ action: 'resource-state', resourceId: pharmacy.id, status: 'available', usable: 5 }, bmC);
  assert.equal(r.status, 403, 'bed manager cannot touch other unit resource');
  ok(await ops({ action: 'resource-state', resourceId: theatre.id, status: 'open' }, smC), 'structure manager sets own resource');
  r = await ops({ action: 'resource-state', resourceId: pharmacy.id, status: 'available', usable: 5 }, smC);
  assert.equal(r.status, 403, 'structure manager cannot touch other unit resource');

  // ---- A -> C transfers ---------------------------------------------------
  const reqC = extra => api(aId, docA, '/transfers', {
    action: 'request', receiver: cUrl, patientRef: 'P', approvedBy: 'Dr A',
    consentRef: 'C-x', report: 'synthetic', urgency: 'routine', ...extra,
  });
  const acceptC = (id, extra = {}) => api(cId, docC, '/transfers', { action: 'accept', id, specialistConfirmed: true, ...extra });
  const holdsFor = async id => ((await api(cId, cOwner, '/ops')).body.holds || []).filter(h => h.transferId === id);

  // Items 1+2: theatre requirement publishes; one patient holds one unit of
  // each required resource, not every matching one.
  const t1 = (await reqC({ patientRef: 'SIM-C1', service: 'cardiology', bed: 'icu' })).body;
  assert.equal(t1.status, 'awaiting_clinician', JSON.stringify(t1));
  ok(await acceptC(t1.id), 'C accepts t1');
  let t1holds = await holdsFor(t1.id);
  assert.equal(t1holds.filter(h => h.kind === 'bed').length, 1, 'one bed held');
  const t1res = t1holds.filter(h => h.kind === 'resource');
  assert.equal(t1res.length, 2, 'theatre + one ventilator held');
  const ventIds = new Set([ventA.id, ventB.id]);
  assert.equal(t1res.filter(h => ventIds.has(h.refId)).length, 1, 'exactly one ventilator pool held');

  // Item 3: resource holds survive arrival; hand-over releases them.
  ok(await api(cId, docC, '/transfers', { action: 'arrive', id: t1.id }), 'arrive t1');
  await api(cId, cOwner, '/beds'); // triggers reconcile through summary()
  t1holds = await holdsFor(t1.id);
  assert.equal(t1holds.filter(h => h.kind === 'bed').length, 0, 'bed hold converted to occupancy');
  assert.equal(t1holds.filter(h => h.kind === 'resource').length, 2, 'resource holds survive arrival');
  ok(await api(cId, docC, '/transfers', { action: 'handover', id: t1.id }), 'handover t1');
  assert.equal((await holdsFor(t1.id)).length, 0, 'handover releases all holds');

  // Item 4: a failed reassignment keeps the existing holds.
  const t2 = (await reqC({ patientRef: 'SIM-C2', service: 'cardiology', bed: 'icu' })).body;
  ok(await acceptC(t2.id), 'C accepts t2');
  const t2holdsBefore = (await holdsFor(t2.id)).length;
  assert(t2holdsBefore >= 2, 't2 holds exist');
  r = await acceptC(t2.id, { bedId: 'no-such-bed' });
  assert.equal(r.status, 400, 'bad reassignment refused');
  assert.equal((await holdsFor(t2.id)).length, t2holdsBefore, 'failed reassignment keeps holds');

  // Items 8+10: local service and bed category match under their parents,
  // and a hospital-wide team counts as on call.
  const t3 = (await reqC({ patientRef: 'SIM-C3', service: 'cardiology', bed: 'hdu' })).body;
  assert.equal(t3.status, 'awaiting_clinician', JSON.stringify(t3));
  ok(await acceptC(t3.id), 'C accepts t3 (local codes + hospital-wide team)');
  const ct3 = await findTransfer(cId, docC, t3.id);
  assert.equal(ct3.destination.bedCode, 'G-SD-1', 'local bed category matched under parent');

  // Item 11: nurse ratio — second patient over 1 nurse × 1:1 is unconfirmed.
  for (const s of ['day', 'night']) ok(await ops({ action: 'shift.put', nodeId: ratio.id, shift: s, nurses: 1, maxRatio: 1 }), `ratio shift ${s}`);
  const t4 = (await reqC({ patientRef: 'SIM-C4', service: 'general_surgery', bed: 'general' })).body;
  assert.equal(t4.status, 'awaiting_clinician', JSON.stringify(t4));
  ok(await acceptC(t4.id), 'first patient within ratio');
  const t5 = (await reqC({ patientRef: 'SIM-C5', service: 'general_surgery', bed: 'general' })).body;
  r = await acceptC(t5.id);
  assert.equal(r.status, 400, 'second patient exceeds nurse ratio');
  for (const s of ['day', 'night']) ok(await ops({ action: 'shift.put', nodeId: ratio.id, shift: s, nurses: 2, maxRatio: 1 }), `ratio relaxed ${s}`);

  // Item 12: a stale resource the request does not need must not block it.
  const { DatabaseSync } = require('node:sqlite');
  const path = require('path');
  const v2 = new DatabaseSync(path.join(__dirname, 'network', 'data', 'network-v2.db'));
  v2.exec('PRAGMA busy_timeout = 5000');
  const aged = v2.prepare('UPDATE resource_state SET updated_at = ? WHERE org_id = ? AND resource_id = ?')
    .run(Date.now() - 5 * 3600e3, cId, pharmacy.id);
  assert.equal(aged.changes, 1, 'stale resource state written');
  v2.close();
  const t6 = (await reqC({ patientRef: 'SIM-C6', service: 'general_surgery', bed: 'general' })).body;
  assert.equal(t6.status, 'awaiting_clinician', JSON.stringify(t6));
  ok(await acceptC(t6.id), 'stale unrelated resource does not block');
  }

  console.log('Multi-hospital checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
