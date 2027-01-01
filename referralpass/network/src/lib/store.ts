// Organisation registry. JSON file for local development only: Cloud Run's disk
// is ephemeral, so move to Cloud SQL (db/schema.sql) before deploying.
import fs from "node:fs";
import path from "node:path";

export const ROLES = ["owner", "admin", "coordinator", "clinician", "bed_manager", "calendar_admin", "auditor"] as const;
export type Role = (typeof ROLES)[number];
export const BEDS = ["icu", "general"];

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
  members: Record<string, Role[]>;
  calendar?: { refreshToken: string; availability: string[]; coordination?: string };
}

export const DATA = process.env.DATA_DIR || path.join(process.cwd(), "data");
const file = path.join(DATA, "network.json");

export function orgs(): Record<string, Org> {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Org>) : {};
}

export function getOrg(id: string): Org {
  const all = orgs();
  if (!Object.hasOwn(all, id)) throw new Error("unknown organisation");
  return all[id];
}

export function saveOrg(org: Org): void {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...orgs(), [org.id]: org }, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export const BASE = process.env.NETWORK_PUBLIC_URL || "http://localhost:4003";
export const orgUrl = (id: string) => `${BASE}/h/${id}`;
