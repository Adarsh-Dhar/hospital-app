// One-off import of the JSON stores (network/data/) into Postgres.
// Run from the repo root with the db container up:
//   node network/scripts/migrate-to-pg.mjs
// Safe to re-run: it clears the tenant tables first, then re-inserts.
// Agent state (data/orgs/<id>/state.json, key.pem) stays file-based — the
// transfers/audit/nonces tables are not populated by this script.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.DATA_DIR || path.join(here, "..", "data");
const URL = process.env.DATABASE_URL || "postgres://referralpass:referralpass@localhost:5436/referralpass";

const read = f => {
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
};

const pool = new pg.Pool({ connectionString: URL });

const TABLES = [
  "calendar_links", "verification_events", "members", "member_scopes",
  "structure_drafts", "structure_versions", "bed_status", "invitations",
  "services", "partners", "capacity", "transfers", "audit", "nonces",
  "organisations",
];

async function main() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const t of TABLES) await client.query(`DELETE FROM ${t}`);

    // --- organisations + members + verification + calendar -----------------
    const orgs = read(path.join(DATA, "network.json")) ?? {};
    for (const o of Object.values(orgs)) {
      await client.query(
        `INSERT INTO organisations (id, name, legal_name, registration_no, city, domain, status, services, partners, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [o.id, o.name, o.legalName, o.registrationNo, o.city, o.domain, o.status,
         o.services ?? [], o.partners ?? [], o.createdAt ? new Date(o.createdAt) : new Date()],
      );
      for (const [email, ms] of Object.entries(o.members ?? {})) {
        for (const m of ms) {
          const role = typeof m === "string" ? m : m.role;
          const nodeId = typeof m === "string" ? "" : (m.nodeId ?? "");
          await client.query(
            "INSERT INTO members (org_id, email, role, node_id) VALUES ($1,$2,$3,$4)",
            [o.id, email, role, nodeId],
          );
          await client.query(
            "INSERT INTO member_scopes (org_id, email, node_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
            [o.id, email, nodeId],
          );
        }
      }
      for (const [seq, v] of (o.verification ?? []).entries()) {
        await client.query(
          "INSERT INTO verification_events (org_id, seq, status, decided_by, reason, at) VALUES ($1,$2,$3,$4,$5,$6)",
          [o.id, seq, v.status, v.by, v.reason, new Date(v.at)],
        );
      }
      if (o.calendar) {
        await client.query(
          "INSERT INTO calendar_links (org_id, secret_ref, availability, coordination_id) VALUES ($1,$2,$3,$4)",
          [o.id, o.calendar.refreshToken, o.calendar.availability ?? [], o.calendar.coordination ?? null],
        );
      }
    }
    console.log(`organisations: ${Object.keys(orgs).length}`);

    // --- invitations --------------------------------------------------------
    const invFile = read(path.join(DATA, "invitations.json")) ?? {};
    let invCount = 0;
    for (const [tokenHash, inv] of Object.entries(invFile)) {
      await client.query(
        `INSERT INTO invitations (id, token_hash, org_id, email, role, node_id, expires_at, accepted_at, revoked)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [inv.id, tokenHash, inv.orgId, inv.email, inv.role, inv.nodeId ?? null,
         new Date(inv.expiresAt), inv.acceptedAt ? new Date(inv.acceptedAt) : null, inv.revoked ?? false],
      );
      invCount++;
    }
    console.log(`invitations: ${invCount}`);

    // --- structure drafts / versions / bed status ----------------------------
    const orgsDir = path.join(DATA, "orgs");
    let drafts = 0, versions = 0, beds = 0;
    for (const orgId of fs.existsSync(orgsDir) ? fs.readdirSync(orgsDir) : []) {
      const s = read(path.join(orgsDir, orgId, "structure.json"));
      if (!s) continue;
      if (s.draft) {
        await client.query(
          "INSERT INTO structure_drafts (org_id, revision, snapshot) VALUES ($1,$2,$3)",
          [orgId, s.revision ?? 0, JSON.stringify(s.draft)],
        );
        drafts++;
      }
      for (const [version, snap] of Object.entries(s.versions ?? {})) {
        await client.query(
          `INSERT INTO structure_versions (org_id, version, snapshot, published_by, published_at)
           VALUES ($1,$2,$3,$4,$5)`,
          [orgId, Number(version), JSON.stringify(snap),
           snap.publishedBy ?? "", snap.publishedAt ? new Date(snap.publishedAt) : new Date()],
        );
        versions++;
      }
      for (const st of Object.values(s.bedStatus ?? {})) {
        await client.query(
          "INSERT INTO bed_status (org_id, bed_id, status, updated_at, updated_by) VALUES ($1,$2,$3,$4,$5)",
          [orgId, st.bedId, st.status, new Date(st.updatedAt), st.updatedBy],
        );
        beds++;
      }
      console.log(`structure ${orgId}: draft=${!!s.draft} versions=${Object.keys(s.versions ?? {}).length} beds=${Object.keys(s.bedStatus ?? {}).length}`);
    }
    console.log(`drafts: ${drafts}, versions: ${versions}, bed_status: ${beds}`);

    await client.query("COMMIT");
    console.log("migration complete");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
