// Organisation registry. Postgres (db/schema.sql) when DATABASE_URL is set;
// otherwise a JSON file for local development without Docker.
import fs from "node:fs";
import path from "node:path";
import { dbEnabled, q, tx } from "./db";

export const ROLES = [
  "owner",
  "admin",
  "structure_manager",
  "coordinator",
  "clinician",
  "bed_manager",
  "calendar_admin",
  "auditor",
] as const;
export type Role = (typeof ROLES)[number];

// A member may hold several memberships: different roles and/or unit scopes.
// nodeId scopes the membership to a structure node and its descendants.
export interface Membership {
  role: Role;
  nodeId?: string;
}

export interface VerificationEvent {
  status: Org["status"];
  by: string;
  reason: string;
  at: number;
}

export interface Org {
  id: string;
  name: string;
  legalName: string;
  registrationNo: string;
  city: string;
  domain: string;
  status: "pending_verification" | "verified" | "suspended" | "rejected";
  services: string[];
  partners: string[];
  members: Record<string, Membership[]>;
  createdAt?: number;
  // IANA time zone (e.g. "Asia/Kolkata") used to evaluate opening hours,
  // nursing shifts and on-call windows. Defaults to server-local time.
  timezone?: string;
  verification?: VerificationEvent[];
  calendar?: { refreshToken: string; availability: string[]; coordination?: string };
  // Test-fixture metadata. Synthetic orgs created by automated test runs are
  // tagged so `pnpm test:cleanup` can delete exactly one run's records without
  // touching demonstration or production hospitals.
  isSynthetic?: boolean;
  isTestFixture?: boolean;
  testRunId?: string;
  createdBy?: string;
}

export const DATA = process.env.DATA_DIR || path.join(process.cwd(), "data");
const file = path.join(DATA, "network.json");

// Migrate the old members format {email: ["role", ...]} to {email: [{role}]}.
function normalize(o: Org): Org {
  const members: Record<string, Membership[]> = {};
  for (const [email, value] of Object.entries(o.members ?? {})) {
    members[email] = (Array.isArray(value) ? value : []).map(m =>
      typeof m === "string" ? { role: m as Role } : m,
    );
  }
  return { ...o, members };
}

// ---------------------------------------------------------------------------
// JSON file backend (no DATABASE_URL)

async function orgsJson(): Promise<Record<string, Org>> {
  if (!fs.existsSync(file)) return {};
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Org>;
  return Object.fromEntries(Object.entries(raw).map(([id, o]) => [id, normalize(o)]));
}

async function saveOrgJson(org: Org): Promise<void> {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...(await orgsJson()), [org.id]: normalize(org) }, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// Postgres backend (db/schema.sql)

interface OrgRow {
  id: string; name: string; legal_name: string; registration_no: string;
  city: string; domain: string; status: Org["status"]; services: string[];
  partners: string[]; created_at: Date; timezone: string | null;
  is_synthetic: boolean | null; is_test_fixture: boolean | null;
  test_run_id: string | null; created_by: string | null;
}

async function orgsPg(): Promise<Record<string, Org>> {
  const [rows, memberRows, verRows, calRows] = await Promise.all([
    q<OrgRow>("SELECT * FROM organisations"),
    q<{ org_id: string; email: string; role: Role; node_id: string }>(
      "SELECT org_id, email, role, node_id FROM members",
    ),
    q<{ org_id: string; seq: string; status: Org["status"]; decided_by: string; reason: string; at: Date }>(
      "SELECT org_id, seq, status, decided_by, reason, at FROM verification_events ORDER BY org_id, seq",
    ),
    q<{ org_id: string; secret_ref: string; availability: string[]; coordination_id: string | null }>(
      "SELECT org_id, secret_ref, availability, coordination_id FROM calendar_links",
    ),
  ]);
  const out: Record<string, Org> = {};
  for (const r of rows) {
    out[r.id] = {
      id: r.id,
      name: r.name,
      legalName: r.legal_name,
      registrationNo: r.registration_no,
      city: r.city,
      domain: r.domain,
      status: r.status,
      services: r.services ?? [],
      partners: r.partners ?? [],
      members: {},
      createdAt: r.created_at ? new Date(r.created_at).getTime() : undefined,
      timezone: r.timezone ?? undefined,
      isSynthetic: r.is_synthetic ?? undefined,
      isTestFixture: r.is_test_fixture ?? undefined,
      testRunId: r.test_run_id ?? undefined,
      createdBy: r.created_by ?? undefined,
    };
  }
  for (const m of memberRows) {
    const o = out[m.org_id];
    if (!o) continue;
    (o.members[m.email] ??= []).push({ role: m.role, nodeId: m.node_id || undefined });
  }
  for (const v of verRows) {
    const o = out[v.org_id];
    if (!o) continue;
    (o.verification ??= []).push({
      status: v.status,
      by: v.decided_by,
      reason: v.reason,
      at: new Date(v.at).getTime(),
    });
  }
  for (const c of calRows) {
    const o = out[c.org_id];
    if (!o) continue;
    o.calendar = {
      refreshToken: c.secret_ref,
      availability: c.availability ?? [],
      coordination: c.coordination_id ?? undefined,
    };
  }
  return out;
}

async function saveOrgPg(org: Org): Promise<void> {
  const o = normalize(org);
  await tx(async query => {
    await query(
      `INSERT INTO organisations (id, name, legal_name, registration_no, city, domain, status, services, partners, created_at, timezone, is_synthetic, is_test_fixture, test_run_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (id) DO UPDATE SET name=$2, legal_name=$3, registration_no=$4, city=$5, domain=$6,
         status=$7, services=$8, partners=$9, timezone=$11, is_synthetic=$12, is_test_fixture=$13,
         test_run_id=$14, created_by=$15`,
      [
        o.id, o.name, o.legalName, o.registrationNo, o.city, o.domain, o.status,
        o.services ?? [], o.partners ?? [], o.createdAt ? new Date(o.createdAt) : new Date(),
        o.timezone ?? null,
        o.isSynthetic ?? false, o.isTestFixture ?? false, o.testRunId ?? null, o.createdBy ?? null,
      ],
    );
    await query("DELETE FROM members WHERE org_id = $1", [o.id]);
    for (const [email, ms] of Object.entries(o.members)) {
      for (const m of ms) {
        await query(
          "INSERT INTO members (org_id, email, role, node_id) VALUES ($1,$2,$3,$4)",
          [o.id, email, m.role, m.nodeId ?? ""],
        );
      }
    }
    await query("DELETE FROM verification_events WHERE org_id = $1", [o.id]);
    for (const [seq, v] of (o.verification ?? []).entries()) {
      await query(
        "INSERT INTO verification_events (org_id, seq, status, decided_by, reason, at) VALUES ($1,$2,$3,$4,$5,$6)",
        [o.id, seq, v.status, v.by, v.reason, new Date(v.at)],
      );
    }
    await query("DELETE FROM calendar_links WHERE org_id = $1", [o.id]);
    if (o.calendar) {
      await query(
        "INSERT INTO calendar_links (org_id, secret_ref, availability, coordination_id) VALUES ($1,$2,$3,$4)",
        [o.id, o.calendar.refreshToken, o.calendar.availability ?? [], o.calendar.coordination ?? null],
      );
    }
  });
}

// ---------------------------------------------------------------------------

export function orgs(): Promise<Record<string, Org>> {
  return dbEnabled() ? orgsPg() : orgsJson();
}

export async function getOrg(id: string): Promise<Org> {
  const all = await orgs();
  if (!Object.hasOwn(all, id)) throw new Error("unknown organisation");
  return all[id];
}

export function saveOrg(org: Org): Promise<void> {
  return dbEnabled() ? saveOrgPg(org) : saveOrgJson(org);
}

export const BASE = process.env.NETWORK_PUBLIC_URL || "http://localhost:4003";
export const orgUrl = (id: string) => `${BASE}/h/${id}`;
