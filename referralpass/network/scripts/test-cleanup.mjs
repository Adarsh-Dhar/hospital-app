// test:cleanup — remove synthetic organisations created by automated tests.
//
//   node scripts/test-cleanup.mjs            dry-run: list what would be deleted
//   node scripts/test-cleanup.mjs --apply    actually delete
//   node scripts/test-cleanup.mjs --run <id> limit to one TEST_RUN_ID
//
// Only organisations flagged is_synthetic are ever touched; permanent demo
// hospitals (Northstar, Meridian, …) and production orgs are never candidates.
// Postgres is used when DATABASE_URL is set; otherwise the JSON/SQLite dev
// stores under DATA_DIR are cleaned instead.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const runIdx = args.indexOf("--run");
const runId = runIdx >= 0 ? args[runIdx + 1] : undefined;

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR || path.join(here, "..", "data");
const databaseUrl = process.env.DATABASE_URL;

// Every table keyed by org_id, discovered at runtime so new operational
// tables are covered automatically. Views are excluded.
async function orgTablesPg(client) {
  const { rows } = await client.query(
    `SELECT c.table_name FROM information_schema.columns c
     JOIN information_schema.tables t
       ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.column_name = 'org_id' AND t.table_type = 'BASE TABLE'
     ORDER BY c.table_name`,
  );
  return rows.map(r => r.table_name);
}

async function cleanupPg() {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows: orgs } = await client.query(
      `SELECT id, name, test_run_id, created_at FROM organisations
       WHERE is_synthetic = true ${runId ? "AND test_run_id = $1" : ""}
       ORDER BY created_at`,
      runId ? [runId] : [],
    );
    if (!orgs.length) {
      console.log("No synthetic organisations found.");
      return;
    }
    const tables = await orgTablesPg(client);
    console.log(`${apply ? "Deleting" : "Would delete"} ${orgs.length} synthetic organisation(s)${runId ? ` for run ${runId}` : ""}:`);
    for (const o of orgs) console.log(`  ${o.id}  ${o.name}  run=${o.test_run_id ?? "-"}`);
    if (!apply) {
      console.log("\nDry run — re-run with --apply to delete. Per-org row counts:");
      for (const o of orgs) {
        const counts = [];
        for (const t of tables) {
          const { rows } = await client.query(`SELECT count(*)::int AS n FROM "${t}" WHERE org_id = $1`, [o.id]);
          if (rows[0].n) counts.push(`${t}:${rows[0].n}`);
        }
        console.log(`  ${o.id}: ${counts.join(", ") || "org row only"}`);
      }
      return;
    }
    for (const o of orgs) {
      // The app may hold row locks on this org's rows (holds, agent state)
      // while workers retry; a deadlock or lock timeout is transient, so
      // retry a few times before declaring the org undeletable.
      let done = false;
      for (let attempt = 1; attempt <= 10 && !done; attempt++) {
        await client.query("BEGIN");
        try {
          // Lock the org row first: child inserts (e.g. message_inbox from a
          // still-running worker) take FOR KEY SHARE on the parent, so they
          // block until COMMIT and then fail the FK check instead of racing
          // our DELETE and aborting the whole cleanup.
          await client.query("SELECT id FROM organisations WHERE id = $1 FOR UPDATE", [o.id]);
          for (const t of tables) {
            if (t === "organisations") continue;
            await client.query(`DELETE FROM "${t}" WHERE org_id = $1`, [o.id]);
          }
          await client.query("DELETE FROM organisations WHERE id = $1", [o.id]);
          await client.query("COMMIT");
          done = true;
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          if (attempt === 10 || !/deadlock|lock timeout/i.test(e.message)) {
            console.error(`  FAILED ${o.id}: ${e.message}`);
            break;
          }
          await new Promise(r => setTimeout(r, 1000 * attempt));
        }
      }
      if (done) {
        // Database rows are gone; now remove the org's local data dir
        // (agent keys, legacy state.json). Only after the delete committed.
        fs.rmSync(path.join(DATA, "orgs", o.id), { recursive: true, force: true });
        console.log(`  deleted ${o.id}`);
      }
    }
  } finally {
    await client.end();
  }
}

async function cleanupJson() {
  const netFile = path.join(DATA, "network.json");
  const orgs = fs.existsSync(netFile) ? JSON.parse(fs.readFileSync(netFile, "utf8")) : {};
  const targets = Object.values(orgs).filter(
    o => o.isSynthetic && (!runId || o.testRunId === runId),
  );
  if (!targets.length) {
    console.log("No synthetic organisations found.");
    return;
  }
  console.log(`${apply ? "Deleting" : "Would delete"} ${targets.length} synthetic organisation(s)${runId ? ` for run ${runId}` : ""}:`);
  for (const o of targets) console.log(`  ${o.id}  ${o.name}  run=${o.testRunId ?? "-"}`);
  if (!apply) {
    console.log("\nDry run — re-run with --apply to delete.");
    return;
  }
  const remaining = { ...orgs };
  for (const o of targets) {
    delete remaining[o.id];
    fs.rmSync(path.join(DATA, "orgs", o.id), { recursive: true, force: true });
    console.log(`  deleted ${o.id}`);
  }
  fs.writeFileSync(netFile, JSON.stringify(remaining, null, 1), { mode: 0o600 });
  // v2 operational rows (sqlite) for the removed orgs.
  const dbFile = path.join(DATA, "network-v2.db");
  if (fs.existsSync(dbFile)) {
    const { DatabaseSync } = await import("node:sqlite");
    const d = new DatabaseSync(dbFile);
    const tables = d.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'",
    ).all().map(r => r.name);
    for (const o of targets) {
      for (const t of tables) {
        const cols = d.prepare(`PRAGMA table_info("${t}")`).all().map(c => c.name);
        if (cols.includes("org_id")) d.prepare(`DELETE FROM "${t}" WHERE org_id = ?`).run(o.id);
      }
    }
    d.close();
  }
}

if (databaseUrl) await cleanupPg();
else await cleanupJson();
