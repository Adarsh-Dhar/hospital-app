// flush() must report a persistence failure even when the rejected save()
// settled and left the pending set before flush() was ever called.
// Run: node packages/protocol/test/flush.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAgent } from "../src/index.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rp-flush-"));
const boom = new Error("db down");
const agent = createAgent({
  dir,
  name: "flush-test",
  port: 0,
  env: { DATA_DIR: path.join(dir, "data"), PUBLIC_URL: "http://localhost:0" },
  onSave: () => Promise.reject(boom),
  manifest: {},
});

agent.log("test.event", { id: "T-1" });
// Let the rejection settle completely before flush() runs — this is the race
// the failedWrites list exists for.
await new Promise(r => setTimeout(r, 20));
await assert.rejects(agent.flush(), e => e === boom);
// The failure was reported once; a later flush with no new writes resolves.
await agent.flush();
agent.log("test.event", { id: "T-2" });
await assert.rejects(agent.flush(), e => e === boom);
console.log("flush.test.mjs: ok");
