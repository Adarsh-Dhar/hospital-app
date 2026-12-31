// Checks that Northstar's agentic-web bundle works: the network validates, every
// agentTools name is a registered page action, and each action runs through the
// runtime's registry against a stubbed API. Run: node --test "northstar/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../public/runtime/actions.js";
import { AgentNetwork, validateNetwork } from "../public/runtime/kernel.js";

const NETWORK_NAME = "northstar_network";
const BASE = "http://localhost:4001";

// The page API, stubbed: site-actions.js calls this site's /api routes.
const calls = [];
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  calls.push({url: u, body: options.body ? JSON.parse(options.body) : null});
  const reply = (status, json) => ({ok: status < 400, status, json: async () => json});
  if (u === "/api/state") return reply(200, {transfers: [{id: "TR-1", status: "awaiting_clinician"}], audit: [], auditIntact: true});
  if (u === "/.well-known/agent.json") return reply(200, {name: "Northstar District General", role: "referrer", protocol: "referralpass/0.1", publicKey: "pk"});
  if (u === "/api/request") return reply(200, {id: "TR-NEW", status: "sending"});
  if (u === "/api/info") {
    const b = options.body ? JSON.parse(options.body) : {};
    return b.id === "TR-404" ? reply(400, {error: "unknown transfer"}) : reply(200, {id: b.id, status: "awaiting_clinician", missing: []});
  }
  if (u === "/api/eta") return reply(200, {id: "TR-1", status: "en_route", warning: "acceptance expires before arrival: reconfirm"});
  if (u === "/api/depart") return reply(200, {id: "TR-1", status: "en_route"});
  if (u === "/api/refuse") return reply(400, {error: "patientRef is required"});
  return reply(404, {error: "not found"});
};

const { registerActions } = await import("../public/site-actions.js");

const scope = {base: BASE, network: NETWORK_NAME};
const load = async () => {
  const config = JSON.parse(await readFile(new URL(`../public/${NETWORK_NAME}.network.json`, import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../public/agent-manifest.json", import.meta.url), "utf8"));
  return {config, manifest, network: new AgentNetwork(config, NETWORK_NAME)};
};
const registry = async () => {
  const r = new ActionRegistry();
  await registerActions({register: r.register.bind(r, scope)});
  return r;
};
const ref = (r, name) => {
  for (const e of r.catalog(scope)) if (e.name === name) return e.ref;
  throw new Error(`Action ${name} is not registered.`);
};
const run = async (r, name, args, confirm = async () => true) => {
  const plan = r.prepare({kind: "action", action: ref(r, name), arguments: args});
  // A declined confirmation makes execute() return null.
  return (await r.execute(plan, confirm, "test"))?.[0] ?? null;
};

test("network file parses and validates", async () => {
  const {network} = await load();
  assert.deepEqual(validateNetwork(network).errors, []);
});

test("every agentTools name is a registered local-only action with no TODO", async () => {
  const {manifest} = await load();
  const r = await registry();
  const registered = new Map(r.catalog(scope).map(e => [e.name, e]));
  for (const name of manifest.actions.agentTools) {
    const entry = registered.get(name);
    assert.ok(entry, `agentTools lists ${name}, but site-actions.js does not register it.`);
    assert.equal(entry.availability, "local-only");
    assert.ok(!JSON.stringify([entry.description, entry.inputSchema]).includes("TODO"), `${name} still has a TODO.`);
    if (entry.effect === "write") {
      assert.ok(entry.description.includes("only when the visitor asks"), `${name} does not say to call it only when the visitor asks.`);
    }
  }
});

test("manifest and network name the same network and front agent", async () => {
  const {config, manifest, network} = await load();
  const n = manifest.networks[0];
  assert.equal(n.name, NETWORK_NAME);
  assert.equal(n.front_man, network.findFrontMan());
  assert.equal(n.hocon, `./${NETWORK_NAME}.network.json`);
  assert.equal(config.metadata.description, n.description);
});

test("read actions return state and public info", async () => {
  const r = await registry();
  const state = await run(r, "get_referral_state", {});
  assert.equal(state.status, "succeeded");
  assert.equal(state.result.ok, true);
  assert.equal(state.result.transfers[0].id, "TR-1");
  const info = await run(r, "get_sender_info", {});
  assert.equal(info.status, "succeeded");
  assert.equal(info.result.name, "Northstar District General");
});

test("write actions call the API and return the receipt", async () => {
  const r = await registry();
  calls.length = 0;
  const info = await run(r, "send_transfer_info", {id: "TR-1", consentRef: "C-9", report: "note"});
  assert.equal(info.status, "succeeded");
  assert.equal(info.result.ok, true);
  assert.deepEqual(calls.find(c => c.url !== "/api/state").body, {id: "TR-1", consentRef: "C-9", report: "note"});
  const eta = await run(r, "report_eta", {id: "TR-1", etaMinutes: 45});
  assert.equal(eta.result.warning.includes("reconfirm"), true);
});

test("irreversible actions run only after the visitor confirms", async () => {
  const r = await registry();
  calls.length = 0;
  const declined = await run(r, "request_transfer", {
    patientRef: "SIM-PAT-001", approvedBy: "Dr A", service: "neurosurgery",
    bed: "icu", urgency: "high", consentRef: "C-1", report: "note",
  }, async () => false);
  assert.equal(declined, null); // the visitor declined: nothing ran
  assert.equal(calls.length, 0);
  const approved = await run(r, "request_transfer", {
    patientRef: "SIM-PAT-001", approvedBy: "Dr A", service: "neurosurgery",
    bed: "icu", urgency: "high",
  });
  assert.equal(approved.status, "succeeded");
  assert.equal(approved.result.id, "TR-NEW");
  const depart = await run(r, "depart_transfer", {id: "TR-1", etaMinutes: 30});
  assert.equal(depart.status, "succeeded");
});

test("a server refusal becomes ok false with the site's reason", async () => {
  const r = await registry();
  const bad = await run(r, "send_transfer_info", {id: "TR-404", consentRef: "x"});
  assert.equal(bad.status, "succeeded");
  assert.equal(bad.result.ok, false);
  assert.equal(bad.result.reason, "unknown transfer");
});
