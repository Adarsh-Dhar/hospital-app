// Validates the generated per-hospital assistant bundle: the manifest, agent
// network, actions module, bridge files and mount script must agree with each
// other and contain no legacy hospital references.
// Run: node network/tests/assistant.test.mjs
import assert from "node:assert/strict";

const gen = await import("../src/lib/assistant-gen.ts");

const org = {
  id: "ORG-test1",
  name: "Test General",
  services: ["cardiology", "neurology"],
  bedCategories: ["icu", "general"],
  partners: [
    { name: "Partner West", url: "http://localhost:4003/h/ORG-west" },
    { name: "Partner East", url: "https://hosp.example/h/ORG-east" },
  ],
  instructions: "custom instructions",
  model: "test/model",
};

const manifest = gen.agentManifest(org, ["http://localhost:4003", "https://hosp.example"]);
const net = gen.networkJson(org);
const siteJs = gen.siteJs(org, gen.allowedActions(["clinician", "owner"]));
const actionsJs = gen.siteActionsJs(org);
const bridgeJs = gen.bridgeActionsJs(org, ["http://localhost:4003", "https://hosp.example"]);

const LEGACY = /northstar|meridian|4001|4002/i;
for (const [label, text] of [
  ["site.js", siteJs],
  ["site-actions.js", actionsJs],
  ["bridge-actions.js", bridgeJs],
]) {
  assert.ok(!LEGACY.test(text), `${label} mentions a legacy hospital`);
}

// Manifest <-> network file agreement.
const entry = manifest.networks[0];
assert.equal(entry.name, "hospital_network");
assert.equal(entry.front_man, "hospital_assistant");
assert.equal(entry.hocon, "./hospital_network.network.json");
assert.deepEqual(manifest.actions.agentTools, [...gen.ALL_ACTIONS]);
assert.equal(manifest.actions.module, "./site-actions.js");
assert.equal(manifest.actions.bridge, "./bridge/action-bridge.html");
assert.deepEqual(manifest.allowed_peers, ["http://localhost:4003", "https://hosp.example"]);

// Network graph: front agent + officer + one toolbox per action + partner refs.
const names = net.tools.map(t => t.name);
assert.ok(names.includes("hospital_assistant"));
assert.ok(names.includes("transfer_officer"));
for (const a of gen.ALL_ACTIONS) assert.ok(names.includes(`website_${a}`), `missing toolbox website_${a}`);
const front = net.tools.find(t => t.name === "hospital_assistant");
const partnerRefs = org.partners.map(p => `${p.url}/assistant/hospital_network`);
for (const ref of partnerRefs) assert.ok(front.tools.includes(ref), `front agent missing partner ${ref}`);
assert.deepEqual(net.link_labels[partnerRefs[0]], "Partner West");
assert.equal(net.llm_config.model_name, "test/model");
assert.ok(front.instructions.includes("{site_name}"));
assert.ok(net.commondefs.replacement_strings.site_name === "Test General");

// site-actions.js registers exactly the manifest's agentTools.
const registered = [...actionsJs.matchAll(/name: "(get_\w+|list_\w+|request_\w+|send_\w+|report_\w+|depart_\w+|cancel_\w+|decide_\w+)"/g)].map(m => m[1]);
assert.deepEqual([...new Set(registered)].sort(), [...gen.ALL_ACTIONS].sort());
assert.ok(actionsJs.includes('/api/orgs/ORG-test1/transfers'));
assert.ok(actionsJs.includes('BED_TYPES = ["icu","general"]'));

// site.js embeds the role-filtered set and per-org greeting.
assert.ok(siteJs.includes('"request_transfer"') && siteJs.includes('"decide_transfer"'));
assert.ok(siteJs.includes("Test General"));
assert.ok(siteJs.includes("/assistant-runtime/runtime/index.js"));
assert.ok(siteJs.includes("/h/ORG-test1/assistant/llm-config"));

// Role filtering: auditor gets read tools only; clinician gets all.
const auditor = gen.allowedActions(["auditor"]);
assert.deepEqual(auditor.sort(), ["get_hospital_info", "get_transfer_state", "list_receivers"].sort());
const clinician = gen.allowedActions(["clinician"]);
assert.equal(clinician.length, gen.ALL_ACTIONS.length);
const coordinator = gen.allowedActions(["coordinator"]);
assert.ok(!coordinator.includes("decide_transfer"));
assert.ok(coordinator.includes("request_transfer"));

// Bridge shares only the public manifest read, gated to partner origins.
assert.ok(bridgeJs.includes('"get_hospital_info"'));
assert.ok(bridgeJs.includes('"availability": "bridge"') || bridgeJs.includes('availability: "bridge"'));
assert.ok(bridgeJs.includes('"http://localhost:4003"'));
assert.ok(bridgeJs.includes('/h/ORG-test1/.well-known/agent.json'));
assert.ok(!bridgeJs.includes("transfers"));

// Small public files agree with the manifest.
assert.deepEqual(gen.linksJson(), { version: 1, networks: { hospital_network: {} } });
assert.equal(gen.bridgeManifest().actions.module, "./bridge-actions.js");
assert.ok(gen.actionBridgeHtml().includes("/assistant-runtime/runtime/action-bridge.js"));

console.log("assistant.test.mjs: ok");
