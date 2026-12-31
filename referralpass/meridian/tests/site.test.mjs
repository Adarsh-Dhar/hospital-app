// Checks that Meridian's agentic-web bundle works: the network validates, every
// agentTools name is a registered page action, and each action runs through the
// runtime's registry against a stubbed API. Run: node --test "meridian/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../public/runtime/actions.js";
import { AgentNetwork, validateNetwork } from "../public/runtime/kernel.js";

const NETWORK_NAME = "meridian_network";
const BASE = "http://localhost:4002";

// The page API, stubbed: site-actions.js calls this site's /api routes.
const calls = [];
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  calls.push({url: u, body: options.body ? JSON.parse(options.body) : null});
  const reply = (status, json) => ({ok: status < 400, status, json: async () => json});
  if (u === "/api/state") return reply(200, {
    transfers: [{id: "TR-1", status: "awaiting_clinician", service: "neurosurgery", bed: "icu"}],
    capacity: {icu: {state: "verified", free: 1, held: 0}, general: {state: "unknown"}},
    audit: [], auditIntact: true,
  });
  if (u === "/.well-known/agent.json") return reply(200, {
    name: "Meridian Regional Specialist", role: "receiver", protocol: "referralpass/0.1",
    services: ["neurosurgery", "cardiology", "trauma"], required: ["consentRef", "report"],
    beds: ["icu", "general"], publicKey: "pk",
  });
  if (u === "/api/capacity") return reply(200, {ok: true});
  if (u === "/api/decide") {
    const b = options.body ? JSON.parse(options.body) : {};
    return b.id === "TR-404" ? reply(400, {error: "unknown transfer"}) : reply(200, {id: b.id, status: "accepted"});
  }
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

test("read actions return state and the public service directory", async () => {
  const r = await registry();
  const state = await run(r, "get_receiver_state", {});
  assert.equal(state.status, "succeeded");
  assert.equal(state.result.ok, true);
  assert.equal(state.result.transfers[0].id, "TR-1");
  const info = await run(r, "get_receiver_info", {});
  assert.equal(info.status, "succeeded");
  assert.deepEqual(info.result.services, ["neurosurgery", "cardiology", "trauma"]);
  assert.equal(info.result.publicKey, undefined);
});

test("set_capacity calls the API", async () => {
  const r = await registry();
  calls.length = 0;
  const res = await run(r, "set_capacity", {bed: "icu", free: 2});
  assert.equal(res.status, "succeeded");
  assert.equal(res.result.ok, true);
  assert.deepEqual(calls.find(c => c.url !== "/api/state").body, {bed: "icu", free: 2});
});

test("decide_transfer runs only after the visitor confirms", async () => {
  const r = await registry();
  calls.length = 0;
  const args = {id: "TR-1", action: "accept", clinician: "Dr M", specialistConfirmed: true};
  const declined = await run(r, "decide_transfer", args, async () => false);
  assert.equal(declined, null); // the visitor declined: nothing ran
  assert.equal(calls.length, 0);
  const approved = await run(r, "decide_transfer", args);
  assert.equal(approved.status, "succeeded");
  assert.equal(approved.result.status, "accepted");
});

test("a server refusal becomes ok false with the site's reason", async () => {
  const r = await registry();
  const bad = await run(r, "decide_transfer", {id: "TR-404", action: "reject", clinician: "Dr M", reason: "no bed"});
  assert.equal(bad.status, "succeeded");
  assert.equal(bad.result.ok, false);
  assert.equal(bad.result.reason, "unknown transfer");
});
