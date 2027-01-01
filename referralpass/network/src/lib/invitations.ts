// Staff invitations: random single-use tokens, stored hashed, expiring after
// 7 days. There is no email sender — the admin copies the link and shares it.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA, getOrg, saveOrg, type Role } from "./store";

export interface Invitation {
  id: string;
  orgId: string;
  email: string;
  role: Role;
  nodeId?: string;
  expiresAt: number;
  acceptedAt?: number;
  revoked?: boolean;
}

const file = path.join(DATA, "invitations.json");
const TTL = 7 * 24 * 3600e3;

function load(): Record<string, Invitation> {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Invitation>;
  } catch {
    return {};
  }
}

function save(all: Record<string, Invitation>) {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export function createInvitation(
  orgId: string,
  input: { email: string; role: Role; nodeId?: string },
): { token: string; invitation: Invitation } {
  const org = getOrg(orgId);
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("valid email required");
  if (input.role === "owner") throw new Error("owners cannot be invited — ask an existing owner");
  const token = crypto.randomBytes(24).toString("base64url");
  const invitation: Invitation = {
    id: crypto.randomUUID().slice(0, 8),
    orgId: org.id,
    email,
    role: input.role,
    nodeId: input.nodeId,
    expiresAt: Date.now() + TTL,
  };
  const all = load();
  all[hash(token)] = invitation;
  save(all);
  return { token, invitation };
}

export function listInvitations(orgId: string): (Invitation & { pending: boolean })[] {
  return Object.values(load())
    .filter(i => i.orgId === orgId)
    .map(i => ({ ...i, pending: !i.acceptedAt && !i.revoked && i.expiresAt > Date.now() }));
}

export function revokeInvitation(orgId: string, id: string): void {
  const all = load();
  const entry = Object.entries(all).find(([, i]) => i.orgId === orgId && i.id === id);
  if (!entry) throw new Error("unknown invitation");
  entry[1].revoked = true;
  save(all);
}

// The accepting Google account must match the invited email exactly.
export function acceptInvitation(token: string, email: string): { orgId: string } {
  const all = load();
  const inv = all[hash(token)];
  if (!inv || inv.revoked || inv.acceptedAt || inv.expiresAt < Date.now()) {
    throw new Error("invitation is invalid or expired");
  }
  if (inv.email !== String(email).trim().toLowerCase()) {
    throw new Error(`this invitation is for ${inv.email}`);
  }
  const org = getOrg(inv.orgId);
  const mine = org.members[inv.email] ?? [];
  if (!mine.some(m => m.role === inv.role && m.nodeId === inv.nodeId)) {
    org.members[inv.email] = [...mine, { role: inv.role, nodeId: inv.nodeId }];
    saveOrg(org);
  }
  inv.acceptedAt = Date.now();
  save(all);
  return { orgId: org.id };
}
