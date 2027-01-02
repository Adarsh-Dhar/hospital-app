// Outbox regression test: two hospitals refer to each other at the same
// moment. Each exchange must run prepare -> send -> apply with the state
// lock held only for the prepare/apply steps — never across the peer HTTP
// call — or the two requests deadlock on each other's locks.
// Run: node packages/protocol/test/outbox.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";

register(new URL("./ts-resolve.mjs", import.meta.url));

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const { createAgent } = await import("../src/index.ts");
const { createReceiver } = await import("../src/receiver.ts");
const { createReferrer } = await import("../src/referrer.ts");

const PORT_A = 24101;
const PORT_B = 24102;
const URL_A = `http://localhost:${PORT_A}`;
const URL_B = `http://localhost:${PORT_B}`;

// Per-org async mutex standing in for the network app's withAgentLock: it
// serialises state mutations but, like the real lock, must never be held
// across the peer HTTP call.
const tails = new Map();
function orgLock(org) {
  return fn => {
    const prev = tails.get(org) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    tails.set(org, next.then(() => undefined, () => undefined));
    return next;
  };
}

function makeHospital(name, port, peerUrl, peerName) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rp-${name}-`));
  const url = `http://localhost:${port}`;
  const agent = createAgent({
    dir,
    name,
    port,
    env: { DATA_DIR: path.join(dir, "data"), PUBLIC_URL: url },
    init: { capacity: {} },
    manifest: { role: "referrer+receiver", protocol: "referralpass/0.1", schemaVersion: 2 },
  });
  const receive = createReceiver(agent, {
    beds: ["general", "icu"],
    services: () => ["icu", "general"],
    peers: () => [peerUrl],
  });
  const refer = createReferrer(agent, {
    receivers: async () => [{ name: peerName, url: peerUrl, services: ["icu", "general"], schemaVersion: 2 }],
    locked: orgLock(name),
  });
  return { agent, receive, refer, url };
}

const a = makeHospital("hospital-a", PORT_A, URL_B, "hospital-b");
const b = makeHospital("hospital-b", PORT_B, URL_A, "hospital-a");

function serve(h, port) {
  return new Promise(resolve => {
    const srv = http.createServer(async (req, res) => {
      try {
        if (req.method === "GET" && req.url === "/.well-known/agent.json") {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({
            name: h.agent.manifest.name ?? h.agent.name,
            publicKey: h.agent.publicKey,
            services: ["icu", "general"],
            schemaVersion: 2,
          }));
          return;
        }
        if (req.method === "POST" && req.url === "/a2a") {
          let raw = "";
          for await (const c of req) raw += c;
          const msg = JSON.parse(raw);
          // Like the network app's /a2a route: the whole handler runs under
          // the org lock.
          const reply = await orgLock(h.agent.name)(() => h.receive.handleA2A(msg));
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(reply));
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      } catch (e) {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: String(e?.message ?? e) }));
      }
    });
    srv.listen(port, () => resolve(srv));
  });
}

const srvA = await serve(a, PORT_A);
const srvB = await serve(b, PORT_B);

try {
  // Simultaneous opposite-direction referrals. With the lock held across the
  // peer call this deadlocks until the 30s HTTP timeout; with the outbox
  // pattern both complete in milliseconds.
  const start = Date.now();
  const [ta, tb] = await Promise.all([
    a.refer.requestTransfer({ receiver: URL_B, patientRef: "SIM-A1", approvedBy: "dr.a", service: "icu", bed: "general", urgency: "routine", consentRef: "C-A1", report: "stable" }),
    b.refer.requestTransfer({ receiver: URL_A, patientRef: "SIM-B1", approvedBy: "dr.b", service: "icu", bed: "general", urgency: "routine", consentRef: "C-B1", report: "stable" }),
  ]);
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 10000, `opposite-direction transfers took ${elapsed}ms — lock held across peer call?`);
  assert.equal(ta.status, "awaiting_clinician");
  assert.equal(tb.status, "awaiting_clinician");

  // The receiver side recorded both incoming transfers.
  const viewA = await a.receive.receiverView();
  const viewB = await b.receive.receiverView();
  assert.equal(viewA.transfers.length, 1);
  assert.equal(viewB.transfers.length, 1);
  assert.equal(viewA.transfers[0].patientRef, "SIM-B1");
  assert.equal(viewB.transfers[0].patientRef, "SIM-A1");

  // Audit chains still verify after the quiet sign/verify round-trips.
  assert.ok(a.agent.intact());
  assert.ok(b.agent.intact());
  assert.ok(a.agent.state.audit.some(e => e.event === "message.sent" && e.detail?.id === ta.id));
  assert.ok(a.agent.state.audit.some(e => e.event === "acceptance.verified" || e.event.startsWith("status.")));

  console.log(`outbox.test.mjs: ok (${elapsed}ms for simultaneous opposite transfers)`);
} finally {
  srvA.close();
  srvB.close();
}
