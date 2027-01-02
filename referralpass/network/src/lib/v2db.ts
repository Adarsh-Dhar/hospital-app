// Operational store for architecture v2: local catalogue entries, live
// resource state, teams/on-call/shifts, transactional holds and audit events.
// SQLite via node:sqlite — real transactions, one file, no server. Everything
// is keyed by org_id; partners never see this data.
import crypto from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA } from "./store";
import type {
  AuditEvent,
  CatalogueEntry,
  Hold,
  OnCall,
  ResourceState,
  Shift,
  Team,
} from "./structure-types";
import { BED_CATEGORIES, CAPABILITY_CODES, RESOURCE_KINDS, SERVICE_CODES } from "@referralpass/protocol/vocab";

const g = globalThis as { __rpV2?: DatabaseSync };

function db(): DatabaseSync {
  if (!g.__rpV2) {
    const d = new DatabaseSync(path.join(DATA, "network-v2.db"));
    d.exec("PRAGMA journal_mode = WAL");
    d.exec(`
      CREATE TABLE IF NOT EXISTS catalogue_entries(
        org_id TEXT NOT NULL, code TEXT NOT NULL, kind TEXT NOT NULL,
        label TEXT NOT NULL, parent TEXT NOT NULL, PRIMARY KEY(org_id, code));
      CREATE TABLE IF NOT EXISTS resource_state(
        org_id TEXT NOT NULL, resource_id TEXT NOT NULL, status TEXT NOT NULL,
        usable INTEGER, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL,
        PRIMARY KEY(org_id, resource_id));
      CREATE TABLE IF NOT EXISTS teams(
        org_id TEXT NOT NULL, id TEXT NOT NULL, specialty TEXT NOT NULL,
        node_ids TEXT NOT NULL, members TEXT NOT NULL, PRIMARY KEY(org_id, id));
      CREATE TABLE IF NOT EXISTS on_call(
        org_id TEXT NOT NULL, id TEXT NOT NULL, team_id TEXT NOT NULL,
        member TEXT NOT NULL, from_at INTEGER NOT NULL, to_at INTEGER NOT NULL,
        PRIMARY KEY(org_id, id));
      CREATE TABLE IF NOT EXISTS shifts(
        org_id TEXT NOT NULL, node_id TEXT NOT NULL, shift TEXT NOT NULL,
        nurses INTEGER NOT NULL, max_ratio REAL NOT NULL,
        PRIMARY KEY(org_id, node_id, shift));
      CREATE TABLE IF NOT EXISTS holds(
        org_id TEXT NOT NULL, id TEXT NOT NULL, transfer_id TEXT NOT NULL,
        kind TEXT NOT NULL, ref_id TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 1,
        detail TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        released_at INTEGER, PRIMARY KEY(org_id, id));
      -- One live hold per bed: the database itself refuses double-booking.
      CREATE UNIQUE INDEX IF NOT EXISTS holds_one_bed
        ON holds(org_id, ref_id) WHERE kind = 'bed' AND released_at IS NULL;
      CREATE INDEX IF NOT EXISTS holds_transfer ON holds(org_id, transfer_id);
      CREATE TABLE IF NOT EXISTS audit_events(
        org_id TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL,
        actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT,
        PRIMARY KEY(org_id, seq));
    `);
    g.__rpV2 = d;
  }
  return g.__rpV2;
}

// Single-process assumption: serialise compound operations per org so a
// reserve check-and-insert cannot interleave with another accept.
const locks = new Map<string, Promise<unknown>>();
export function withOrgLock<T>(orgId: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = locks.get(orgId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(orgId, next.then(() => undefined, () => undefined));
  return next;
}

const all = <T>(sql: string, ...params: (string | number | null)[]) =>
  db().prepare(sql).all(...params) as unknown as T[];
const run = (sql: string, ...params: (string | number | null)[]) =>
  db().prepare(sql).run(...params);

const json = <T>(v: unknown): T => JSON.parse(String(v ?? "[]")) as T;

// ---------------------------------------------------------------------------
// Catalogue: core codes ship in vocab.ts; local entries map to a core parent.

interface CatalogueRow { org_id: string; code: string; kind: string; label: string; parent: string }

export async function catalogue(orgId: string): Promise<CatalogueEntry[]> {
  return all<CatalogueRow>(
    "SELECT org_id, code, kind, label, parent FROM catalogue_entries WHERE org_id = ?", orgId,
  ).map(r => ({ orgId: r.org_id, code: r.code, kind: r.kind as CatalogueEntry["kind"], label: r.label, parent: r.parent }));
}

// The core parents a catalogue kind may map to: a local service must point
// at a service code, a local bed category at a bed category, and so on.
const PARENT_CODES: Record<CatalogueEntry["kind"], readonly string[]> = {
  service: SERVICE_CODES,
  bed_category: BED_CATEGORIES,
  resource_type: RESOURCE_KINDS,
  capability: CAPABILITY_CODES,
};

export async function putCatalogueEntry(e: Omit<CatalogueEntry, "orgId">, orgId: string): Promise<void> {
  if (!e.parent || !(PARENT_CODES[e.kind] ?? []).includes(e.parent)) {
    throw new Error(`unknown core parent for ${e.kind}: ${e.parent}`);
  }
  if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(e.code)) throw new Error("code must be a lowercase slug");
  run(
    "INSERT INTO catalogue_entries(org_id, code, kind, label, parent) VALUES (?,?,?,?,?) " +
    "ON CONFLICT(org_id, code) DO UPDATE SET kind=excluded.kind, label=excluded.label, parent=excluded.parent",
    orgId, e.code, e.kind, e.label.slice(0, 120), e.parent,
  );
}

export async function deleteCatalogueEntry(orgId: string, code: string): Promise<void> {
  run("DELETE FROM catalogue_entries WHERE org_id = ? AND code = ?", orgId, code);
}

// Resolve any code to the shared code partners understand: local entries map
// to their core parent; core and unknown codes pass through unchanged.
export async function codeResolver(orgId: string): Promise<(code: string) => string> {
  const local = new Map((await catalogue(orgId)).map(e => [`local:${e.code}`, e.parent]));
  return (code: string) => local.get(code) ?? code;
}

// Every code the hospital can legitimately use: core vocab plus its locals.
export async function knownCodes(orgId: string) {
  const local = await catalogue(orgId);
  const svc = new Set<string>(SERVICE_CODES as readonly string[]);
  const cap = new Set<string>(CAPABILITY_CODES as readonly string[]);
  const rt = new Set<string>(RESOURCE_KINDS as readonly string[]);
  const bc = new Set<string>(BED_CATEGORIES as readonly string[]);
  for (const e of local) {
    const code = `local:${e.code}`;
    if (e.kind === "service") svc.add(code);
    else if (e.kind === "capability") cap.add(code);
    else if (e.kind === "resource_type") rt.add(code);
    else if (e.kind === "bed_category") bc.add(code);
  }
  return { services: svc, capabilities: cap, resourceTypes: rt, bedCategories: bc };
}

// Structure mutations may only use core codes or local: codes that exist in
// this hospital's catalogue under the matching kind. Resource requirements
// (offering needsResources, resource types) may also name capability codes —
// assess matches them against resource type/kind the same way.
export async function checkKnownCodes(
  orgId: string,
  input: { services?: string[]; bedCategories?: string[]; resourceTypes?: string[]; capabilities?: string[] },
): Promise<void> {
  const known = await knownCodes(orgId);
  const resourceReq = new Set([...known.resourceTypes, ...known.capabilities]);
  const checks: [string[] | undefined, Set<string>, string][] = [
    [input.services, known.services, "service"],
    [input.bedCategories, known.bedCategories, "bed category"],
    [input.capabilities, known.capabilities, "capability"],
    [input.resourceTypes, resourceReq, "resource type"],
  ];
  for (const [codes, allowed, label] of checks) {
    const bad = (codes ?? []).filter(c => !allowed.has(c));
    if (bad.length) throw new Error(`unknown ${label} code(s): ${bad.join(", ")} — add them to the local catalogue first`);
  }
}

// ---------------------------------------------------------------------------
// Live resource state.

interface ResourceStateRow { org_id: string; resource_id: string; status: string; usable: number | null; updated_at: number; updated_by: string }
const toResourceState = (r: ResourceStateRow): ResourceState => ({
  orgId: r.org_id, resourceId: r.resource_id, status: r.status as ResourceState["status"],
  usable: r.usable ?? undefined, updatedAt: r.updated_at, updatedBy: r.updated_by,
});

export async function resourceStates(orgId: string): Promise<ResourceState[]> {
  return all<ResourceStateRow>(
    "SELECT org_id, resource_id, status, usable, updated_at, updated_by FROM resource_state WHERE org_id = ?", orgId,
  ).map(toResourceState);
}

export async function resourceState(orgId: string, resourceId: string): Promise<ResourceState | null> {
  const rows = all<ResourceStateRow>(
    "SELECT org_id, resource_id, status, usable, updated_at, updated_by FROM resource_state WHERE org_id = ? AND resource_id = ?",
    orgId, resourceId,
  );
  return rows[0] ? toResourceState(rows[0]) : null;
}

export async function setResourceState(
  orgId: string, resourceId: string,
  status: string, usable: number | undefined, by: string,
): Promise<void> {
  run(
    "INSERT INTO resource_state(org_id, resource_id, status, usable, updated_at, updated_by) VALUES (?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, resource_id) DO UPDATE SET status=excluded.status, usable=excluded.usable, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
    orgId, resourceId, status, usable ?? null, Date.now(), by,
  );
}

// ---------------------------------------------------------------------------
// Teams, on-call, shifts.

interface TeamRow { org_id: string; id: string; specialty: string; node_ids: string; members: string }

export async function teams(orgId: string): Promise<Team[]> {
  return all<TeamRow>(
    "SELECT org_id, id, specialty, node_ids, members FROM teams WHERE org_id = ?", orgId,
  ).map(r => ({ orgId: r.org_id, id: r.id, specialty: r.specialty, nodeIds: json<string[]>(r.node_ids), members: json<string[]>(r.members) }));
}

export async function putTeam(t: Omit<Team, "orgId">, orgId: string): Promise<void> {
  run(
    "INSERT INTO teams(org_id, id, specialty, node_ids, members) VALUES (?,?,?,?,?) " +
    "ON CONFLICT(org_id, id) DO UPDATE SET specialty=excluded.specialty, node_ids=excluded.node_ids, members=excluded.members",
    orgId, t.id, t.specialty, JSON.stringify(t.nodeIds), JSON.stringify(t.members),
  );
}

export async function deleteTeam(orgId: string, id: string): Promise<void> {
  db().exec("BEGIN");
  try {
    run("DELETE FROM on_call WHERE org_id = ? AND team_id = ?", orgId, id);
    run("DELETE FROM teams WHERE org_id = ? AND id = ?", orgId, id);
    db().exec("COMMIT");
  } catch (e) {
    db().exec("ROLLBACK");
    throw e;
  }
}

interface OnCallRow { org_id: string; id: string; team_id: string; member: string; from_at: number; to_at: number }

export async function onCall(orgId: string): Promise<OnCall[]> {
  return all<OnCallRow>(
    "SELECT org_id, id, team_id, member, from_at, to_at FROM on_call WHERE org_id = ?", orgId,
  ).map(r => ({ orgId: r.org_id, id: r.id, teamId: r.team_id, member: r.member, fromAt: r.from_at, toAt: r.to_at }));
}

export async function putOnCall(o: Omit<OnCall, "orgId">, orgId: string): Promise<void> {
  run(
    "INSERT INTO on_call(org_id, id, team_id, member, from_at, to_at) VALUES (?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, id) DO UPDATE SET team_id=excluded.team_id, member=excluded.member, from_at=excluded.from_at, to_at=excluded.to_at",
    orgId, o.id, o.teamId, o.member, o.fromAt, o.toAt,
  );
}

export async function deleteOnCall(orgId: string, id: string): Promise<void> {
  run("DELETE FROM on_call WHERE org_id = ? AND id = ?", orgId, id);
}

interface ShiftRow { org_id: string; node_id: string; shift: string; nurses: number; max_ratio: number }

export async function shifts(orgId: string): Promise<Shift[]> {
  return all<ShiftRow>(
    "SELECT org_id, node_id, shift, nurses, max_ratio FROM shifts WHERE org_id = ?", orgId,
  ).map(r => ({ orgId: r.org_id, nodeId: r.node_id, shift: r.shift as Shift["shift"], nurses: r.nurses, maxRatio: r.max_ratio }));
}

export async function putShift(nodeId: string, shift: string, nurses: number, maxRatio: number, orgId: string): Promise<void> {
  run(
    "INSERT INTO shifts(org_id, node_id, shift, nurses, max_ratio) VALUES (?,?,?,?,?) " +
    "ON CONFLICT(org_id, node_id, shift) DO UPDATE SET nurses=excluded.nurses, max_ratio=excluded.max_ratio",
    orgId, nodeId, shift, nurses, maxRatio,
  );
}

export async function deleteShift(orgId: string, nodeId: string, shift: string): Promise<void> {
  run("DELETE FROM shifts WHERE org_id = ? AND node_id = ? AND shift = ?", orgId, nodeId, shift);
}

// ---------------------------------------------------------------------------
// Holds: the authority on what is committed. Active = not released and not
// expired. Reserve runs inside BEGIN IMMEDIATE so two accepts cannot take the
// last unit.

const HOLD_ACTIVE = "released_at IS NULL AND expires_at > ?";

interface HoldRow {
  org_id: string; id: string; transfer_id: string; kind: string; ref_id: string;
  qty: number; detail: string | null; created_at: number; expires_at: number; released_at: number | null;
}

export async function holds(orgId: string, transferId?: string): Promise<Hold[]> {
  const now = Date.now();
  const rows = transferId
    ? all<HoldRow>(`SELECT * FROM holds WHERE org_id = ? AND transfer_id = ? AND ${HOLD_ACTIVE}`, orgId, transferId, now)
    : all<HoldRow>(`SELECT * FROM holds WHERE org_id = ? AND ${HOLD_ACTIVE}`, orgId, now);
  return rows.map(h => ({
    orgId, id: h.id, transferId: h.transfer_id, kind: h.kind as Hold["kind"],
    refId: h.ref_id, qty: h.qty, detail: h.detail ?? undefined,
    createdAt: h.created_at, expiresAt: h.expires_at, releasedAt: h.released_at ?? undefined,
  }));
}

export interface HoldItem {
  kind: "bed" | "resource";
  refId: string;
  qty?: number;
  detail?: string;
}

// capacityOf: for resource holds, how many units are usable right now. Beds
// are single-unit and protected by the unique index instead; a quantity
// resource over-commit fails the whole reserve (all or nothing). Any holds
// the transfer already has are released inside the same transaction, so a
// failed reassignment never leaves the transfer with no commitment.
export async function reserveHolds(
  orgId: string,
  transferId: string,
  items: HoldItem[],
  expiresAt: number,
  capacityOf?: (refId: string) => number,
): Promise<void> {
  await withOrgLock(orgId, () => {
    const d = db();
    d.exec("BEGIN IMMEDIATE");
    try {
      const now = Date.now();
      // Re-accepting replaces this transfer's previous holds atomically.
      run("UPDATE holds SET released_at = ? WHERE org_id = ? AND transfer_id = ? AND released_at IS NULL", now, orgId, transferId);
      // Lazy expiry keeps the table honest without a sweeper.
      run("UPDATE holds SET released_at = ? WHERE org_id = ? AND released_at IS NULL AND expires_at <= ?", now, orgId, now);
      for (const it of items) {
        const qty = Math.max(1, Math.floor(it.qty ?? 1));
        if (it.kind === "resource" && capacityOf) {
          const held = all<{ total: number }>(
            `SELECT COALESCE(SUM(qty),0) AS total FROM holds WHERE org_id = ? AND kind = 'resource' AND ref_id = ? AND ${HOLD_ACTIVE}`,
            orgId, it.refId, now,
          )[0]?.total ?? 0;
          if (held + qty > capacityOf(it.refId)) {
            throw new Error(`resource ${it.refId} has no unheld units`);
          }
        }
        run(
          "INSERT INTO holds(org_id, id, transfer_id, kind, ref_id, qty, detail, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)",
          orgId, `H-${crypto.randomUUID().slice(0, 8)}`, transferId, it.kind, it.refId, qty,
          it.detail ?? null, now, expiresAt,
        );
      }
      d.exec("COMMIT");
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
  });
}

export async function releaseHolds(orgId: string, transferId: string, kind?: "bed" | "resource"): Promise<void> {
  if (kind) {
    run("UPDATE holds SET released_at = ? WHERE org_id = ? AND transfer_id = ? AND kind = ? AND released_at IS NULL", Date.now(), orgId, transferId, kind);
  } else {
    run("UPDATE holds SET released_at = ? WHERE org_id = ? AND transfer_id = ? AND released_at IS NULL", Date.now(), orgId, transferId);
  }
}

// Beds with a live hold — the publish guard and capacity checks share this.
export async function heldBedIds(orgId: string, excludeTransferId?: string): Promise<Set<string>> {
  const now = Date.now();
  const rows = all<{ ref_id: string; transfer_id: string }>(
    `SELECT DISTINCT ref_id, transfer_id FROM holds WHERE org_id = ? AND kind = 'bed' AND ${HOLD_ACTIVE}`, orgId, now,
  );
  return new Set(rows.filter(r => r.transfer_id !== excludeTransferId).map(r => r.ref_id));
}

// ---------------------------------------------------------------------------
// Audit events for operational changes.

export async function audit(orgId: string, actor: string, action: string, detail?: Record<string, unknown>): Promise<void> {
  const seqRows = all<{ seq: number }>("SELECT COALESCE(MAX(seq),0)+1 AS seq FROM audit_events WHERE org_id = ?", orgId);
  run(
    "INSERT INTO audit_events(org_id, seq, at, actor, action, detail) VALUES (?,?,?,?,?,?)",
    orgId, seqRows[0].seq, Date.now(), actor, action, detail ? JSON.stringify(detail) : null,
  );
}

interface AuditRow { org_id: string; seq: number; at: number; actor: string; action: string; detail: string | null }

export async function auditEvents(orgId: string, limit = 200): Promise<AuditEvent[]> {
  const rows = all<AuditRow>(
    "SELECT org_id, seq, at, actor, action, detail FROM audit_events WHERE org_id = ? ORDER BY seq DESC LIMIT ?",
    orgId, limit,
  );
  return rows
    .map(r => ({
      orgId: r.org_id, seq: r.seq, at: r.at, actor: r.actor, action: r.action,
      detail: r.detail ? json<Record<string, unknown>>(r.detail) : undefined,
    }))
    .reverse();
}
