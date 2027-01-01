// Organisation registry. JSON file for local development only: Cloud Run's disk
// is ephemeral, so move to Cloud SQL (db/schema.sql) before deploying.
import fs from "node:fs";
import path from "node:path";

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
  status: "pending_verification" | "verified" | "suspended";
  services: string[];
  partners: string[];
  members: Record<string, Membership[]>;
  createdAt?: number;
  verification?: VerificationEvent[];
  calendar?: { refreshToken: string; availability: string[]; coordination?: string };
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

export function orgs(): Record<string, Org> {
  if (!fs.existsSync(file)) return {};
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Org>;
  return Object.fromEntries(Object.entries(raw).map(([id, o]) => [id, normalize(o)]));
}

export function getOrg(id: string): Org {
  const all = orgs();
  if (!Object.hasOwn(all, id)) throw new Error("unknown organisation");
  return all[id];
}

export function saveOrg(org: Org): void {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...orgs(), [org.id]: normalize(org) }, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export const BASE = process.env.NETWORK_PUBLIC_URL || "http://localhost:4003";
export const orgUrl = (id: string) => `${BASE}/h/${id}`;
