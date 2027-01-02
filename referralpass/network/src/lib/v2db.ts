// Operational store for architecture v2: local catalogue entries, live
// resource state, teams/on-call/shifts, staff credentials, equipment assets,
// transactional holds and audit events. Everything is keyed by org_id;
// partners never see this data.
//
// Two backends share one code path: PostgreSQL when DATABASE_URL is set
// (db/schema.sql), otherwise a local SQLite file so development needs no
// server. All SQL below uses `?` placeholders; the Postgres executor rewrites
// them to $n. Times are epoch milliseconds everywhere.
import crypto from "node:crypto";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync } from "node:sqlite";
import { DATA } from "./store";
import { dbEnabled, q, tx } from "./db";
import type {
  AuditEvent,
  CatalogueEntry,
  EquipmentAsset,
  Hold,
  OnCall,
  ResourceState,
  Shift,
  StaffCredential,
  Team,
} from "./structure-types";
import { BED_CATEGORIES, CAPABILITY_CODES, RESOURCE_KINDS, SERVICE_CODES } from "@referralpass/protocol/vocab";

const g = globalThis as { __rpV2?: DatabaseSync };

function lite(): DatabaseSync {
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
        start_min INTEGER, end_min INTEGER, days TEXT, members TEXT,
        supervisor TEXT, effective_from INTEGER, effective_to INTEGER,
        PRIMARY KEY(org_id, node_id, shift));
      CREATE TABLE IF NOT EXISTS staff_credentials(
        org_id TEXT NOT NULL, email TEXT NOT NULL, specialty TEXT NOT NULL,
        status TEXT NOT NULL, credential_ref TEXT, expires_at INTEGER,
        updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL,
        PRIMARY KEY(org_id, email, specialty));
      CREATE TABLE IF NOT EXISTS equipment_assets(
        org_id TEXT NOT NULL, id TEXT NOT NULL,
        resource_id TEXT, node_id TEXT,
        asset_tag TEXT NOT NULL, equipment TEXT NOT NULL,
        manufacturer TEXT, model TEXT, serial TEXT, department TEXT,
        capabilities TEXT NOT NULL DEFAULT '[]', location TEXT,
        status TEXT NOT NULL DEFAULT 'available',
        condition TEXT, last_inspection_at INTEGER, next_maintenance_at INTEGER,
        maintenance_until INTEGER, responsible TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL,
        PRIMARY KEY(org_id, id));
      CREATE UNIQUE INDEX IF NOT EXISTS equipment_assets_tag ON equipment_assets(org_id, asset_tag);
      CREATE TABLE IF NOT EXISTS holds(
        org_id TEXT NOT NULL, id TEXT NOT NULL, transfer_id TEXT NOT NULL,
        kind TEXT NOT NULL, ref_id TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 1,
        detail TEXT, start_at INTEGER, end_at INTEGER,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        released_at INTEGER,
        created_by TEXT, confirmed_by TEXT, released_by TEXT,
        PRIMARY KEY(org_id, id));
      -- One live hold per bed: the database itself refuses double-booking.
      CREATE UNIQUE INDEX IF NOT EXISTS holds_one_bed
        ON holds(org_id, ref_id) WHERE kind = 'bed' AND released_at IS NULL;
      CREATE INDEX IF NOT EXISTS holds_transfer ON holds(org_id, transfer_id);
      CREATE TABLE IF NOT EXISTS audit_events(
        org_id TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL,
        actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT,
        PRIMARY KEY(org_id, seq));
      CREATE TABLE IF NOT EXISTS calendar_connections(
        org_id TEXT NOT NULL, id TEXT NOT NULL, email TEXT,
        sealed_refresh_token TEXT NOT NULL, calendars TEXT NOT NULL DEFAULT '[]',
        coordination_id TEXT, created_at INTEGER NOT NULL,
        scopes TEXT, last_refresh_at INTEGER, last_freebusy_at INTEGER, last_error TEXT,
        PRIMARY KEY(org_id, id));
      CREATE TABLE IF NOT EXISTS calendar_mappings(
        org_id TEXT NOT NULL, connection_id TEXT NOT NULL, calendar_id TEXT NOT NULL,
        target_kind TEXT NOT NULL, target_id TEXT NOT NULL,
        PRIMARY KEY(org_id, connection_id, calendar_id, target_kind, target_id));
      CREATE TABLE IF NOT EXISTS agent_configs(
        org_id TEXT PRIMARY KEY, instructions TEXT, model TEXT,
        manifest TEXT NOT NULL DEFAULT '{}', published_capabilities TEXT NOT NULL DEFAULT '{}',
        updated_by TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_config_versions(
        org_id TEXT NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL,
        updated_by TEXT, at INTEGER NOT NULL,
        PRIMARY KEY(org_id, version));
      CREATE TABLE IF NOT EXISTS agent_keys(
        org_id TEXT NOT NULL, key_id TEXT NOT NULL, kind TEXT NOT NULL,
        public_key TEXT NOT NULL, sealed_key TEXT, created_at INTEGER NOT NULL,
        PRIMARY KEY(org_id, key_id));
    `);
    // Migrate databases created before hold windows, staff credentials,
    // richer shift definitions and equipment assets.
    const alters: [string, string][] = [
      ["holds", "ALTER TABLE holds ADD COLUMN start_at INTEGER"],
      ["holds", "ALTER TABLE holds ADD COLUMN end_at INTEGER"],
      ["shifts", "ALTER TABLE shifts ADD COLUMN start_min INTEGER"],
      ["shifts", "ALTER TABLE shifts ADD COLUMN end_min INTEGER"],
      ["shifts", "ALTER TABLE shifts ADD COLUMN days TEXT"],
      ["shifts", "ALTER TABLE shifts ADD COLUMN members TEXT"],
      ["shifts", "ALTER TABLE shifts ADD COLUMN supervisor TEXT"],
      ["shifts", "ALTER TABLE shifts ADD COLUMN effective_from INTEGER"],
      ["shifts", "ALTER TABLE shifts ADD COLUMN effective_to INTEGER"],
      ["holds", "ALTER TABLE holds ADD COLUMN created_by TEXT"],
      ["holds", "ALTER TABLE holds ADD COLUMN confirmed_by TEXT"],
      ["holds", "ALTER TABLE holds ADD COLUMN released_by TEXT"],
      ["calendar_connections", "ALTER TABLE calendar_connections ADD COLUMN scopes TEXT"],
      ["calendar_connections", "ALTER TABLE calendar_connections ADD COLUMN last_refresh_at INTEGER"],
      ["calendar_connections", "ALTER TABLE calendar_connections ADD COLUMN last_freebusy_at INTEGER"],
      ["calendar_connections", "ALTER TABLE calendar_connections ADD COLUMN last_error TEXT"],
    ];
    for (const [, ddl] of alters) {
      try { d.exec(ddl); } catch { /* column already exists or table missing */ }
    }
    g.__rpV2 = d;
  }
  return g.__rpV2;
}

// `?` placeholders -> $1..$n for Postgres. Only ever used on our own SQL,
// which contains no literal question marks.
const toPg = (sql: string): string => {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
};

type Row = Record<string, unknown>;
type Sel = <T = Row>(sql: string, ...params: unknown[]) => Promise<T[]>;
type Cmd = (sql: string, ...params: unknown[]) => Promise<void>;
interface BE { sel: Sel; cmd: Cmd }

const liteBE: BE = {
  sel: async <T,>(sql: string, ...p: unknown[]) => lite().prepare(sql).all(...(p as never[])) as unknown as T[],
  cmd: async (sql: string, ...p: unknown[]) => { lite().prepare(sql).run(...(p as never[])); },
};

const pgBE: BE = {
  sel: async <T,>(sql: string, ...p: unknown[]) => (await q<T>(toPg(sql), p)) as T[],
  cmd: async (sql: string, ...p: unknown[]) => { await q(toPg(sql), p); },
};

const be = (): BE => (dbEnabled() ? pgBE : liteBE);

// Single-process assumption for the SQLite backend: serialise compound
// operations per org so a reserve check-and-insert cannot interleave. The
// Postgres backend relies on row locks inside transactions instead.
//
// The lock is reentrant within one async context: withAgentLock holds the
// org lock for a whole agent mutation, and that mutation legitimately calls
// inTx() for the same org (e.g. reserve -> reserveHolds). Without
// reentrancy the inner acquisition would queue behind the outer one and
// deadlock the request while its Postgres advisory lock stays held.
// Reentrancy is scoped by AsyncLocalStorage, so a nested HTTP request
// handled in a different async context still serialises normally.
const locks = new Map<string, Promise<unknown>>();
const heldLocks = new AsyncLocalStorage<ReadonlySet<string>>();
export function withOrgLock<T>(orgId: string, fn: () => T | Promise<T>): Promise<T> {
  const held = heldLocks.getStore();
  if (held?.has(orgId)) return Promise.resolve().then(fn);
  const prev = locks.get(orgId) ?? Promise.resolve();
  const ctx = new Set(held ?? []);
  ctx.add(orgId);
  const run = () => heldLocks.run(ctx, fn);
  const next = prev.then(run, run);
  locks.set(orgId, next.then(() => undefined, () => undefined));
  return next;
}

const all = async <T>(sql: string, ...params: unknown[]): Promise<T[]> =>
  (await be().sel(sql, ...params)) as unknown as T[];
const run = (sql: string, ...params: unknown[]) => be().cmd(sql, ...params);

// JSON payload columns are TEXT in SQLite but jsonb in Postgres, where the
// driver returns them already parsed. Accept both shapes.
const json = <T>(v: unknown): T =>
  (typeof v === "string" ? JSON.parse(v) : v ?? []) as T;

// Run fn inside a transaction on whichever backend is active. `b` is the
// executor pair bound to that transaction.
async function inTx<T>(orgId: string, fn: (b: BE) => Promise<T>): Promise<T> {
  if (dbEnabled()) {
    // Same single-process serialisation as the SQLite path: check-and-insert
    // sequences (reserve, audit seq) must not interleave within this server.
    return withOrgLock(orgId, () => tx(async (query) => {
      const b: BE = {
        sel: async <T,>(sql: string, ...p: unknown[]) => (await query<T>(toPg(sql), p)) as T[],
        cmd: async (sql: string, ...p: unknown[]) => { await query(toPg(sql), p); },
      };
      return fn(b);
    }));
  }
  return withOrgLock(orgId, async () => {
    const d = lite();
    d.exec("BEGIN IMMEDIATE");
    try {
      const out = await fn(liteBE);
      d.exec("COMMIT");
      return out;
    } catch (e) {
      d.exec("ROLLBACK");
      throw e;
    }
  });
}

// ---------------------------------------------------------------------------
// Catalogue: core codes ship in vocab.ts; local entries map to a core parent.

interface CatalogueRow { org_id: string; code: string; kind: string; label: string; parent: string }

export async function catalogue(orgId: string): Promise<CatalogueEntry[]> {
  return all<CatalogueRow>(
    "SELECT org_id, code, kind, label, parent FROM catalogue_entries WHERE org_id = ?", orgId,
  ).then(rows => rows.map(r => ({ orgId: r.org_id, code: r.code, kind: r.kind as CatalogueEntry["kind"], label: r.label, parent: r.parent })));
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
  await run(
    "INSERT INTO catalogue_entries(org_id, code, kind, label, parent) VALUES (?,?,?,?,?) " +
    "ON CONFLICT(org_id, code) DO UPDATE SET kind=excluded.kind, label=excluded.label, parent=excluded.parent",
    orgId, e.code, e.kind, e.label.slice(0, 120), e.parent,
  );
}

export async function deleteCatalogueEntry(orgId: string, code: string): Promise<void> {
  await run("DELETE FROM catalogue_entries WHERE org_id = ? AND code = ?", orgId, code);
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
  usable: r.usable ?? undefined, updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
});

export async function resourceStates(orgId: string): Promise<ResourceState[]> {
  return (await all<ResourceStateRow>(
    "SELECT org_id, resource_id, status, usable, updated_at, updated_by FROM resource_state WHERE org_id = ?", orgId,
  )).map(toResourceState);
}

export async function resourceState(orgId: string, resourceId: string): Promise<ResourceState | null> {
  const rows = await all<ResourceStateRow>(
    "SELECT org_id, resource_id, status, usable, updated_at, updated_by FROM resource_state WHERE org_id = ? AND resource_id = ?",
    orgId, resourceId,
  );
  return rows[0] ? toResourceState(rows[0]) : null;
}

export async function setResourceState(
  orgId: string, resourceId: string,
  status: string, usable: number | undefined, by: string,
): Promise<void> {
  await run(
    "INSERT INTO resource_state(org_id, resource_id, status, usable, updated_at, updated_by) VALUES (?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, resource_id) DO UPDATE SET status=excluded.status, usable=excluded.usable, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
    orgId, resourceId, status, usable ?? null, Date.now(), by,
  );
}

// ---------------------------------------------------------------------------
// Teams, on-call, shifts.

interface TeamRow { org_id: string; id: string; specialty: string; node_ids: string; members: string }

export async function teams(orgId: string): Promise<Team[]> {
  return (await all<TeamRow>(
    "SELECT org_id, id, specialty, node_ids, members FROM teams WHERE org_id = ?", orgId,
  )).map(r => ({ orgId: r.org_id, id: r.id, specialty: r.specialty, nodeIds: json<string[]>(r.node_ids), members: json<string[]>(r.members) }));
}

export async function putTeam(t: Omit<Team, "orgId">, orgId: string): Promise<void> {
  await run(
    "INSERT INTO teams(org_id, id, specialty, node_ids, members) VALUES (?,?,?,?,?) " +
    "ON CONFLICT(org_id, id) DO UPDATE SET specialty=excluded.specialty, node_ids=excluded.node_ids, members=excluded.members",
    orgId, t.id, t.specialty, JSON.stringify(t.nodeIds), JSON.stringify(t.members),
  );
}

export async function deleteTeam(orgId: string, id: string): Promise<void> {
  await inTx(orgId, async b => {
    await b.cmd("DELETE FROM on_call WHERE org_id = ? AND team_id = ?", orgId, id);
    await b.cmd("DELETE FROM teams WHERE org_id = ? AND id = ?", orgId, id);
  });
}

interface OnCallRow { org_id: string; id: string; team_id: string; member: string; from_at: number; to_at: number }

export async function onCall(orgId: string): Promise<OnCall[]> {
  return (await all<OnCallRow>(
    "SELECT org_id, id, team_id, member, from_at, to_at FROM on_call WHERE org_id = ?", orgId,
  )).map(r => ({ orgId: r.org_id, id: r.id, teamId: r.team_id, member: r.member, fromAt: Number(r.from_at), toAt: Number(r.to_at) }));
}

export async function putOnCall(o: Omit<OnCall, "orgId">, orgId: string): Promise<void> {
  await run(
    "INSERT INTO on_call(org_id, id, team_id, member, from_at, to_at) VALUES (?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, id) DO UPDATE SET team_id=excluded.team_id, member=excluded.member, from_at=excluded.from_at, to_at=excluded.to_at",
    orgId, o.id, o.teamId, o.member, o.fromAt, o.toAt,
  );
}

export async function deleteOnCall(orgId: string, id: string): Promise<void> {
  await run("DELETE FROM on_call WHERE org_id = ? AND id = ?", orgId, id);
}

interface ShiftRow {
  org_id: string; node_id: string; shift: string; nurses: number; max_ratio: number;
  start_min: number | null; end_min: number | null; days: string | null; members: string | null;
  supervisor: string | null; effective_from: number | null; effective_to: number | null;
}

const toShift = (r: ShiftRow): Shift => ({
  orgId: r.org_id, nodeId: r.node_id, shift: r.shift, nurses: r.nurses, maxRatio: Number(r.max_ratio),
  startMin: r.start_min ?? undefined, endMin: r.end_min ?? undefined,
  days: r.days ? json<number[]>(r.days) : undefined,
  members: r.members ? json<string[]>(r.members) : undefined,
  supervisor: r.supervisor ?? undefined,
  effectiveFrom: r.effective_from == null ? undefined : Number(r.effective_from),
  effectiveTo: r.effective_to == null ? undefined : Number(r.effective_to),
});

export async function shifts(orgId: string): Promise<Shift[]> {
  return (await all<ShiftRow>(
    "SELECT org_id, node_id, shift, nurses, max_ratio, start_min, end_min, days, members, supervisor, effective_from, effective_to FROM shifts WHERE org_id = ?", orgId,
  )).map(toShift);
}

export async function putShift(s: Omit<Shift, "orgId">, orgId: string): Promise<void> {
  await run(
    "INSERT INTO shifts(org_id, node_id, shift, nurses, max_ratio, start_min, end_min, days, members, supervisor, effective_from, effective_to) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, node_id, shift) DO UPDATE SET nurses=excluded.nurses, max_ratio=excluded.max_ratio, " +
    "start_min=excluded.start_min, end_min=excluded.end_min, days=excluded.days, members=excluded.members, " +
    "supervisor=excluded.supervisor, effective_from=excluded.effective_from, effective_to=excluded.effective_to",
    orgId, s.nodeId, s.shift, s.nurses, s.maxRatio,
    s.startMin ?? null, s.endMin ?? null,
    s.days ? JSON.stringify(s.days) : null,
    s.members ? JSON.stringify(s.members) : null,
    s.supervisor ?? null,
    s.effectiveFrom ?? null, s.effectiveTo ?? null,
  );
}

export async function deleteShift(orgId: string, nodeId: string, shift: string): Promise<void> {
  await run("DELETE FROM shifts WHERE org_id = ? AND node_id = ? AND shift = ?", orgId, nodeId, shift);
}

// ---------------------------------------------------------------------------
// Staff credentials: specialty qualifications for clinicians. A verified,
// unexpired credential is required before an on-call assignment can satisfy
// a specialist requirement.

interface StaffCredentialRow {
  org_id: string; email: string; specialty: string; status: string;
  credential_ref: string | null; expires_at: number | null;
  updated_at: number; updated_by: string;
}

const toCredential = (r: StaffCredentialRow): StaffCredential => ({
  orgId: r.org_id, email: r.email, specialty: r.specialty,
  status: r.status as StaffCredential["status"],
  credentialRef: r.credential_ref ?? undefined,
  expiresAt: r.expires_at == null ? undefined : Number(r.expires_at),
  updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
});

export async function staffCredentials(orgId: string): Promise<StaffCredential[]> {
  return (await all<StaffCredentialRow>(
    "SELECT * FROM staff_credentials WHERE org_id = ?", orgId,
  )).map(toCredential);
}

const CREDENTIAL_STATUSES = ["verified", "unverified", "expired", "revoked"] as const;

export async function putStaffCredential(
  orgId: string,
  c: { email: string; specialty: string; status: string; credentialRef?: string; expiresAt?: number },
  by: string,
): Promise<void> {
  const email = c.email.trim().toLowerCase();
  const specialty = c.specialty.trim();
  if (!email || !specialty) throw new Error("email and specialty are required");
  if (!(CREDENTIAL_STATUSES as readonly string[]).includes(c.status)) {
    throw new Error(`status must be one of: ${CREDENTIAL_STATUSES.join(", ")}`);
  }
  await run(
    "INSERT INTO staff_credentials(org_id, email, specialty, status, credential_ref, expires_at, updated_at, updated_by) " +
    "VALUES (?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, email, specialty) DO UPDATE SET status=excluded.status, " +
    "credential_ref=excluded.credential_ref, expires_at=excluded.expires_at, " +
    "updated_at=excluded.updated_at, updated_by=excluded.updated_by",
    orgId, email, specialty.slice(0, 120), c.status, c.credentialRef ?? null,
    c.expiresAt ?? null, Date.now(), by,
  );
}

export async function deleteStaffCredential(orgId: string, email: string, specialty: string): Promise<void> {
  await run(
    "DELETE FROM staff_credentials WHERE org_id = ? AND email = ? AND specialty = ?",
    orgId, email.trim().toLowerCase(), specialty.trim(),
  );
}

// ---------------------------------------------------------------------------
// Equipment assets: individual inventoried items (a specific ventilator, a
// named theatre microscope) rather than anonymous capacity counts. Assets
// may link to a structure resource and/or node; feasibility only counts
// assets that are available and not inside a maintenance window.

interface AssetRow {
  org_id: string; id: string; resource_id: string | null; node_id: string | null;
  asset_tag: string; equipment: string; manufacturer: string | null; model: string | null;
  serial: string | null; department: string | null; capabilities: string | null; location: string | null;
  status: string; condition: string | null; last_inspection_at: number | null;
  next_maintenance_at: number | null; maintenance_until: number | null; responsible: string | null;
  created_at: number; updated_at: number; updated_by: string;
}

const toAsset = (r: AssetRow): EquipmentAsset => ({
  orgId: r.org_id, id: r.id,
  resourceId: r.resource_id ?? undefined, nodeId: r.node_id ?? undefined,
  assetTag: r.asset_tag, equipment: r.equipment,
  manufacturer: r.manufacturer ?? undefined, model: r.model ?? undefined,
  serial: r.serial ?? undefined, department: r.department ?? undefined,
  capabilities: r.capabilities ? json<string[]>(r.capabilities) : [],
  location: r.location ?? undefined,
  status: r.status as EquipmentAsset["status"],
  condition: r.condition ?? undefined,
  lastInspectionAt: r.last_inspection_at == null ? undefined : Number(r.last_inspection_at),
  nextMaintenanceAt: r.next_maintenance_at == null ? undefined : Number(r.next_maintenance_at),
  maintenanceUntil: r.maintenance_until == null ? undefined : Number(r.maintenance_until),
  responsible: r.responsible ?? undefined,
  createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), updatedBy: r.updated_by,
});

export async function assets(orgId: string): Promise<EquipmentAsset[]> {
  return (await all<AssetRow>(
    "SELECT * FROM equipment_assets WHERE org_id = ? ORDER BY asset_tag", orgId,
  )).map(toAsset);
}

const ASSET_STATUSES = ["available", "in_use", "maintenance", "out_of_service", "retired"] as const;

export interface AssetInput {
  id?: string;
  resourceId?: string;
  nodeId?: string;
  assetTag?: string;
  equipment?: string;
  manufacturer?: string;
  model?: string;
  serial?: string;
  department?: string;
  capabilities?: string[];
  location?: string;
  status?: string;
  condition?: string;
  lastInspectionAt?: number;
  nextMaintenanceAt?: number;
  maintenanceUntil?: number;
  responsible?: string;
}

export async function putAsset(orgId: string, a: AssetInput, by: string): Promise<EquipmentAsset> {
  const id = a.id ?? `A-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  // Merge onto the existing row so partial updates (e.g. a status flip)
  // never wipe fields the caller did not resend.
  const prevRows = await all<AssetRow>("SELECT * FROM equipment_assets WHERE org_id = ? AND id = ?", orgId, id);
  const prev = prevRows[0] ? toAsset(prevRows[0]) : undefined;
  const createdAt = prev ? prev.createdAt : now;
  const tag = (a.assetTag ?? prev?.assetTag ?? "").trim();
  const equipment = (a.equipment ?? prev?.equipment ?? "").trim();
  if (!tag || tag.length > 60) throw new Error("assetTag is required (max 60 characters)");
  if (!equipment || equipment.length > 120) throw new Error("equipment is required (max 120 characters)");
  const status = a.status ?? prev?.status ?? "available";
  if (!(ASSET_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`status must be one of: ${ASSET_STATUSES.join(", ")}`);
  }
  const pick = <K extends keyof EquipmentAsset>(k: K, v: EquipmentAsset[K] | undefined): EquipmentAsset[K] | undefined =>
    v !== undefined ? v : prev?.[k];
  await run(
    "INSERT INTO equipment_assets(org_id, id, resource_id, node_id, asset_tag, equipment, manufacturer, model, serial, " +
    "department, capabilities, location, status, condition, last_inspection_at, next_maintenance_at, maintenance_until, " +
    "responsible, created_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, id) DO UPDATE SET resource_id=excluded.resource_id, node_id=excluded.node_id, " +
    "asset_tag=excluded.asset_tag, equipment=excluded.equipment, manufacturer=excluded.manufacturer, model=excluded.model, " +
    "serial=excluded.serial, department=excluded.department, capabilities=excluded.capabilities, location=excluded.location, " +
    "status=excluded.status, condition=excluded.condition, last_inspection_at=excluded.last_inspection_at, " +
    "next_maintenance_at=excluded.next_maintenance_at, maintenance_until=excluded.maintenance_until, " +
    "responsible=excluded.responsible, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
    orgId, id,
    pick("resourceId", a.resourceId) ?? null, pick("nodeId", a.nodeId) ?? null,
    tag, equipment,
    pick("manufacturer", a.manufacturer) ?? null, pick("model", a.model) ?? null,
    pick("serial", a.serial) ?? null, pick("department", a.department) ?? null,
    JSON.stringify(pick("capabilities", a.capabilities) ?? []),
    pick("location", a.location) ?? null, status,
    pick("condition", a.condition) ?? null,
    pick("lastInspectionAt", a.lastInspectionAt) ?? null,
    pick("nextMaintenanceAt", a.nextMaintenanceAt) ?? null,
    pick("maintenanceUntil", a.maintenanceUntil) ?? null,
    pick("responsible", a.responsible) ?? null,
    createdAt, now, by,
  );
  const rows = await all<AssetRow>("SELECT * FROM equipment_assets WHERE org_id = ? AND id = ?", orgId, id);
  return toAsset(rows[0]);
}

export async function deleteAsset(orgId: string, id: string): Promise<void> {
  await run("DELETE FROM equipment_assets WHERE org_id = ? AND id = ?", orgId, id);
}

// ---------------------------------------------------------------------------
// Holds: the authority on what is committed. Active = not released and not
// expired. Reserve runs inside a transaction so two accepts cannot take the
// last unit.

const HOLD_ACTIVE = "released_at IS NULL AND expires_at > ?";

interface HoldRow {
  org_id: string; id: string; transfer_id: string; kind: string; ref_id: string;
  qty: number; detail: string | null; start_at: number | null; end_at: number | null;
  created_at: number; expires_at: number; released_at: number | null;
  created_by: string | null; confirmed_by: string | null; released_by: string | null;
}

const toHold = (h: HoldRow): Hold => ({
  orgId: h.org_id, id: h.id, transferId: h.transfer_id, kind: h.kind as Hold["kind"],
  refId: h.ref_id, qty: h.qty, detail: h.detail ?? undefined,
  startAt: h.start_at == null ? undefined : Number(h.start_at),
  endAt: h.end_at == null ? undefined : Number(h.end_at),
  createdAt: Number(h.created_at), expiresAt: Number(h.expires_at), releasedAt: h.released_at == null ? undefined : Number(h.released_at),
  createdBy: h.created_by ?? undefined, confirmedBy: h.confirmed_by ?? undefined, releasedBy: h.released_by ?? undefined,
});

export async function holds(orgId: string, transferId?: string): Promise<Hold[]> {
  const now = Date.now();
  const rows = transferId
    ? await all<HoldRow>(`SELECT * FROM holds WHERE org_id = ? AND transfer_id = ? AND ${HOLD_ACTIVE}`, orgId, transferId, now)
    : await all<HoldRow>(`SELECT * FROM holds WHERE org_id = ? AND ${HOLD_ACTIVE}`, orgId, now);
  return rows.map(toHold);
}

export interface HoldItem {
  kind: "bed" | "resource";
  refId: string;
  qty?: number;
  detail?: string;
  // Reserved window for session-mode resources. When set, only holds whose
  // windows overlap count against capacity; windowless holds still block.
  startAt?: number;
  endAt?: number;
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
  by?: string,
): Promise<void> {
  await inTx(orgId, async b => {
    const now = Date.now();
    // Re-accepting replaces this transfer's previous holds atomically; the
    // staff member re-accepting is recorded as the releasing actor.
    await b.cmd("UPDATE holds SET released_at = ?, released_by = ? WHERE org_id = ? AND transfer_id = ? AND released_at IS NULL", now, by ?? null, orgId, transferId);
    // Lazy expiry keeps the table honest without a sweeper.
    await b.cmd("UPDATE holds SET released_at = ? WHERE org_id = ? AND released_at IS NULL AND expires_at <= ?", now, orgId, now);
    for (const it of items) {
      const qty = Math.max(1, Math.floor(it.qty ?? 1));
      // Serialise check-and-insert per resource across server processes:
      // withOrgLock only covers this process, so Postgres needs an advisory
      // lock keyed on the resource or two concurrent reserves could both pass
      // the capacity SUM before either inserts.
      if (dbEnabled()) {
        await b.cmd("SELECT pg_advisory_xact_lock(hashtext(?))", [`holds:${orgId}:${it.refId}`]);
      }
      if (it.kind === "resource" && capacityOf) {
        // Windowed holds only conflict with holds whose windows overlap
        // (or that have no window at all). Windowless items keep the old
        // behaviour: every active hold counts.
        const windowed = Number.isFinite(it.startAt) && Number.isFinite(it.endAt);
        const heldRows = windowed
          ? await b.sel<{ total: number }>(
              `SELECT COALESCE(SUM(qty),0) AS total FROM holds
               WHERE org_id = ? AND kind = 'resource' AND ref_id = ? AND ${HOLD_ACTIVE}
                 AND (start_at IS NULL OR end_at IS NULL OR (start_at < ? AND end_at > ?))`,
              orgId, it.refId, now, it.endAt!, it.startAt!,
            )
          : await b.sel<{ total: number }>(
              `SELECT COALESCE(SUM(qty),0) AS total FROM holds WHERE org_id = ? AND kind = 'resource' AND ref_id = ? AND ${HOLD_ACTIVE}`,
              orgId, it.refId, now,
            );
        const held = Number(heldRows[0]?.total ?? 0);
        if (held + qty > capacityOf(it.refId)) {
          throw new Error(
            windowed
              ? `resource ${it.refId} is already reserved for that time`
              : `resource ${it.refId} has no unheld units`,
          );
        }
      }
      try {
        await b.cmd(
          "INSERT INTO holds(org_id, id, transfer_id, kind, ref_id, qty, detail, start_at, end_at, created_at, expires_at, created_by, confirmed_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
          orgId, `H-${crypto.randomUUID().slice(0, 8)}`, transferId, it.kind, it.refId, qty,
          it.detail ?? null,
          it.startAt ?? null, it.endAt ?? null, now, expiresAt,
          by ?? null, by ?? null,
        );
      } catch (e) {
        // The holds_one_bed unique index is the cross-process guard for bed
        // double-booking; surface it as a domain error, not a raw SQL failure.
        const msg = (e as Error).message ?? "";
        if (msg.includes("holds_one_bed") || msg.includes("UNIQUE")) {
          throw new Error(`${it.kind} ${it.refId} is already reserved`);
        }
        throw e;
      }
    }
  });
}

export async function releaseHolds(orgId: string, transferId: string, kind?: "bed" | "resource", by?: string): Promise<void> {
  if (kind) {
    await run("UPDATE holds SET released_at = ?, released_by = ? WHERE org_id = ? AND transfer_id = ? AND kind = ? AND released_at IS NULL", Date.now(), by ?? null, orgId, transferId, kind);
  } else {
    await run("UPDATE holds SET released_at = ?, released_by = ? WHERE org_id = ? AND transfer_id = ? AND released_at IS NULL", Date.now(), by ?? null, orgId, transferId);
  }
}

// Full reservation history for the reservations screen: active, released and
// expired holds, newest first. `releasedAt` distinguishes a manual release
// from lazy expiry (compare releasedAt vs expiresAt when rendering status).
export async function holdHistory(orgId: string): Promise<Hold[]> {
  const rows = await all<HoldRow>(
    `SELECT * FROM holds WHERE org_id = ? ORDER BY created_at DESC LIMIT 500`, orgId,
  );
  return rows.map(toHold);
}

// Manual release of a single hold by an authorised operator. Returns false
// when the hold is unknown, already released, or belongs to another org.
export async function releaseHold(orgId: string, holdId: string, by?: string): Promise<boolean> {
  const rows = await all<{ id: string }>(
    `SELECT id FROM holds WHERE org_id = ? AND id = ? AND released_at IS NULL`, orgId, holdId,
  );
  if (!rows.length) return false;
  await run("UPDATE holds SET released_at = ?, released_by = ? WHERE org_id = ? AND id = ?", Date.now(), by ?? null, orgId, holdId);
  return true;
}

// Beds with a live hold — the publish guard and capacity checks share this.
export async function heldBedIds(orgId: string, excludeTransferId?: string): Promise<Set<string>> {
  const now = Date.now();
  const rows = await all<{ ref_id: string; transfer_id: string }>(
    `SELECT DISTINCT ref_id, transfer_id FROM holds WHERE org_id = ? AND kind = 'bed' AND ${HOLD_ACTIVE}`, orgId, now,
  );
  return new Set(rows.filter(r => r.transfer_id !== excludeTransferId).map(r => r.ref_id));
}

// ---------------------------------------------------------------------------
// Audit events for operational changes.

export async function audit(orgId: string, actor: string, action: string, detail?: Record<string, unknown>): Promise<void> {
  if (dbEnabled()) {
    // One statement + advisory lock: seq allocation cannot race.
    await tx(async query => {
      await query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [orgId]);
      await query(
        `INSERT INTO audit_events(org_id, seq, at, actor, action, detail)
         SELECT $1, COALESCE(MAX(seq),0)+1, $2, $3, $4, $5 FROM audit_events WHERE org_id = $1`,
        [orgId, Date.now(), actor, action, detail ? JSON.stringify(detail) : null],
      );
    });
    return;
  }
  await inTx(orgId, async b => {
    const seqRows = await b.sel<{ seq: number }>("SELECT COALESCE(MAX(seq),0)+1 AS seq FROM audit_events WHERE org_id = ?", orgId);
    await b.cmd(
      "INSERT INTO audit_events(org_id, seq, at, actor, action, detail) VALUES (?,?,?,?,?,?)",
      orgId, Number(seqRows[0].seq), Date.now(), actor, action, detail ? JSON.stringify(detail) : null,
    );
  });
}

interface AuditRow { org_id: string; seq: number; at: number; actor: string; action: string; detail: string | null }

export async function auditEvents(orgId: string, limit = 200): Promise<AuditEvent[]> {
  const rows = await all<AuditRow>(
    "SELECT org_id, seq, at, actor, action, detail FROM audit_events WHERE org_id = ? ORDER BY seq DESC LIMIT ?",
    orgId, limit,
  );
  return rows
    .map(r => ({
      orgId: r.org_id, seq: Number(r.seq), at: Number(r.at), actor: r.actor, action: r.action,
      detail: r.detail ? json<Record<string, unknown>>(r.detail) : undefined,
    }))
    .reverse();
}

// ---------------------------------------------------------------------------
// Calendar connections, mappings and agent configuration. Refresh tokens and
// key material arrive already sealed (AES-256-GCM via calendar.seal); this
// store never sees plaintext secrets.

export interface CalendarConnection {
  orgId: string;
  id: string;
  email?: string;
  sealedRefreshToken: string;
  calendars: string[];
  coordinationId?: string;
  createdAt: number;
  // Diagnostics only — never token material.
  scopes?: string;
  lastRefreshAt?: number;
  lastFreeBusyAt?: number;
  lastError?: string;
}

interface CalConnRow {
  org_id: string; id: string; email: string | null; sealed_refresh_token: string;
  calendars: string; coordination_id: string | null; created_at: number;
  scopes?: string | null; last_refresh_at?: number | null;
  last_freebusy_at?: number | null; last_error?: string | null;
}

const CAL_CONN_COLS =
  "org_id, id, email, sealed_refresh_token, calendars, coordination_id, created_at, " +
  "scopes, last_refresh_at, last_freebusy_at, last_error";

const toCalConn = (r: CalConnRow): CalendarConnection => ({
  orgId: r.org_id, id: r.id, email: r.email ?? undefined,
  sealedRefreshToken: r.sealed_refresh_token,
  calendars: json<string[]>(r.calendars || "[]"),
  coordinationId: r.coordination_id ?? undefined,
  createdAt: Number(r.created_at),
  scopes: r.scopes ?? undefined,
  lastRefreshAt: r.last_refresh_at != null ? Number(r.last_refresh_at) : undefined,
  lastFreeBusyAt: r.last_freebusy_at != null ? Number(r.last_freebusy_at) : undefined,
  lastError: r.last_error ?? undefined,
});

export async function calendarConnections(orgId: string): Promise<CalendarConnection[]> {
  return (await all<CalConnRow>(
    `SELECT ${CAL_CONN_COLS} FROM calendar_connections WHERE org_id = ?`, orgId,
  )).map(toCalConn);
}

export async function putCalendarConnection(c: Omit<CalendarConnection, "orgId" | "createdAt"> & { createdAt?: number }, orgId: string): Promise<void> {
  const prev = (await calendarConnections(orgId)).find(x => x.id === c.id);
  await run(
    "INSERT INTO calendar_connections(org_id, id, email, sealed_refresh_token, calendars, coordination_id, created_at) VALUES (?,?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, id) DO UPDATE SET email=excluded.email, sealed_refresh_token=excluded.sealed_refresh_token, " +
    "calendars=excluded.calendars, coordination_id=excluded.coordination_id",
    orgId, c.id, c.email ?? null, c.sealedRefreshToken,
    JSON.stringify(c.calendars ?? []), c.coordinationId ?? null,
    prev?.createdAt ?? c.createdAt ?? Date.now(),
  );
}

// Update only the diagnostics columns — used by the calendar client after
// each token refresh / API call. Best-effort; never carries secrets.
export async function patchCalendarConnection(
  orgId: string,
  id: string,
  patch: { scopes?: string; lastRefreshAt?: number; lastFreeBusyAt?: number; lastError?: string | null },
): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const col = (name: string, v: unknown) => {
    params.push(v);
    sets.push(`${name} = ?`);
  };
  if (patch.scopes !== undefined) col("scopes", patch.scopes);
  if (patch.lastRefreshAt !== undefined) col("last_refresh_at", patch.lastRefreshAt);
  if (patch.lastFreeBusyAt !== undefined) col("last_freebusy_at", patch.lastFreeBusyAt);
  if (patch.lastError !== undefined) col("last_error", patch.lastError);
  if (!sets.length) return;
  await run(
    `UPDATE calendar_connections SET ${sets.join(", ")} WHERE org_id = ? AND id = ?`,
    ...params, orgId, id,
  );
}

export async function deleteCalendarConnection(orgId: string, id: string): Promise<void> {
  await inTx(orgId, async b => {
    await b.cmd("DELETE FROM calendar_mappings WHERE org_id = ? AND connection_id = ?", orgId, id);
    await b.cmd("DELETE FROM calendar_connections WHERE org_id = ? AND id = ?", orgId, id);
  });
}

export interface CalendarMapping {
  orgId: string;
  connectionId: string;
  calendarId: string;
  targetKind: string; // e.g. "availability" | "department" | "resource"
  targetId: string;
}

export async function calendarMappings(orgId: string): Promise<CalendarMapping[]> {
  return all<{
    org_id: string; connection_id: string; calendar_id: string; target_kind: string; target_id: string;
  }>(
    "SELECT org_id, connection_id, calendar_id, target_kind, target_id FROM calendar_mappings WHERE org_id = ?", orgId,
  ).then(rows => rows.map(r => ({
    orgId: r.org_id, connectionId: r.connection_id, calendarId: r.calendar_id,
    targetKind: r.target_kind, targetId: r.target_id,
  })));
}

export async function putCalendarMapping(m: Omit<CalendarMapping, "orgId">, orgId: string): Promise<void> {
  await run(
    "INSERT INTO calendar_mappings(org_id, connection_id, calendar_id, target_kind, target_id) VALUES (?,?,?,?,?) " +
    "ON CONFLICT(org_id, connection_id, calendar_id, target_kind, target_id) DO NOTHING",
    orgId, m.connectionId, m.calendarId, m.targetKind, m.targetId,
  );
}

export async function deleteCalendarMapping(orgId: string, connectionId: string, calendarId: string, targetKind: string, targetId: string): Promise<void> {
  await run(
    "DELETE FROM calendar_mappings WHERE org_id = ? AND connection_id = ? AND calendar_id = ? AND target_kind = ? AND target_id = ?",
    orgId, connectionId, calendarId, targetKind, targetId,
  );
}

// ---------------------------------------------------------------------------
// Agent configuration: instructions, model choice, published capabilities and
// a versioned history. The signing identity itself is per-org key material;
// agent_keys records its public half (and an optional sealed private half for
// deployments that want the key managed here rather than in env/files).

export interface AgentConfig {
  orgId: string;
  instructions?: string;
  model?: string;
  manifest: Record<string, unknown>;
  publishedCapabilities: Record<string, unknown>;
  updatedBy?: string;
  updatedAt: number;
}

interface AgentConfigRow {
  org_id: string; instructions: string | null; model: string | null;
  manifest: string; published_capabilities: string; updated_by: string | null; updated_at: number;
}

const toAgentConfig = (r: AgentConfigRow): AgentConfig => ({
  orgId: r.org_id,
  instructions: r.instructions ?? undefined,
  model: r.model ?? undefined,
  manifest: json<Record<string, unknown>>(r.manifest || "{}"),
  publishedCapabilities: json<Record<string, unknown>>(r.published_capabilities || "{}"),
  updatedBy: r.updated_by ?? undefined,
  updatedAt: Number(r.updated_at),
});

export async function getAgentConfig(orgId: string): Promise<AgentConfig | null> {
  const rows = await all<AgentConfigRow>(
    "SELECT org_id, instructions, model, manifest, published_capabilities, updated_by, updated_at FROM agent_configs WHERE org_id = ?", orgId,
  );
  return rows[0] ? toAgentConfig(rows[0]) : null;
}

export async function putAgentConfig(
  orgId: string,
  c: { instructions?: string; model?: string; manifest?: Record<string, unknown>; publishedCapabilities?: Record<string, unknown> },
  by: string,
): Promise<AgentConfig> {
  return inTx(orgId, async b => {
    const prevRows = await b.sel<AgentConfigRow>(
      "SELECT org_id, instructions, model, manifest, published_capabilities, updated_by, updated_at FROM agent_configs WHERE org_id = ?", orgId,
    );
    const prev = prevRows[0] ? toAgentConfig(prevRows[0]) : null;
    const next: AgentConfig = {
      orgId,
      instructions: c.instructions !== undefined ? c.instructions : prev?.instructions,
      model: c.model !== undefined ? c.model : prev?.model,
      manifest: c.manifest ?? prev?.manifest ?? {},
      publishedCapabilities: c.publishedCapabilities ?? prev?.publishedCapabilities ?? {},
      updatedBy: by,
      updatedAt: Date.now(),
    };
    await b.cmd(
      "INSERT INTO agent_configs(org_id, instructions, model, manifest, published_capabilities, updated_by, updated_at) VALUES (?,?,?,?,?,?,?) " +
      "ON CONFLICT(org_id) DO UPDATE SET instructions=excluded.instructions, model=excluded.model, manifest=excluded.manifest, " +
      "published_capabilities=excluded.published_capabilities, updated_by=excluded.updated_by, updated_at=excluded.updated_at",
      orgId, next.instructions ?? null, next.model ?? null,
      JSON.stringify(next.manifest), JSON.stringify(next.publishedCapabilities), by, next.updatedAt,
    );
    const vRows = await b.sel<{ version: number }>("SELECT COALESCE(MAX(version),0)+1 AS version FROM agent_config_versions WHERE org_id = ?", orgId);
    await b.cmd(
      "INSERT INTO agent_config_versions(org_id, version, snapshot, updated_by, at) VALUES (?,?,?,?,?)",
      orgId, Number(vRows[0].version), JSON.stringify(next), by, next.updatedAt,
    );
    return next;
  });
}

export async function agentConfigVersions(orgId: string, limit = 20): Promise<{ version: number; snapshot: AgentConfig; updatedBy?: string; at: number }[]> {
  const rows = await all<{ org_id: string; version: number; snapshot: string; updated_by: string | null; at: number }>(
    "SELECT org_id, version, snapshot, updated_by, at FROM agent_config_versions WHERE org_id = ? ORDER BY version DESC LIMIT ?",
    orgId, limit,
  );
  return rows.map(r => ({
    version: Number(r.version),
    snapshot: json<AgentConfig>(r.snapshot),
    updatedBy: r.updated_by ?? undefined,
    at: Number(r.at),
  }));
}

export interface AgentKeyRef {
  orgId: string;
  keyId: string;
  kind: string;
  publicKey: string;
  sealedKey?: string;
  createdAt: number;
}

export async function agentKeys(orgId: string): Promise<AgentKeyRef[]> {
  return all<{
    org_id: string; key_id: string; kind: string; public_key: string; sealed_key: string | null; created_at: number;
  }>(
    "SELECT org_id, key_id, kind, public_key, sealed_key, created_at FROM agent_keys WHERE org_id = ?", orgId,
  ).then(rows => rows.map(r => ({
    orgId: r.org_id, keyId: r.key_id, kind: r.kind, publicKey: r.public_key,
    sealedKey: r.sealed_key ?? undefined, createdAt: Number(r.created_at),
  })));
}

export async function putAgentKey(k: Omit<AgentKeyRef, "orgId" | "createdAt"> & { createdAt?: number }, orgId: string): Promise<void> {
  await run(
    "INSERT INTO agent_keys(org_id, key_id, kind, public_key, sealed_key, created_at) VALUES (?,?,?,?,?,?) " +
    "ON CONFLICT(org_id, key_id) DO UPDATE SET kind=excluded.kind, public_key=excluded.public_key, sealed_key=excluded.sealed_key",
    orgId, k.keyId, k.kind, k.publicKey, k.sealedKey ?? null, k.createdAt ?? Date.now(),
  );
}
