// Staff invitations: random single-use tokens, stored hashed, expiring after
// 7 days. There is no email sender — the admin copies the link and shares it.
// Postgres when DATABASE_URL is set; otherwise a JSON file.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DATA, getOrg, saveOrg, type Role } from "./store";
import { storeFor } from "./structure-store";
import { dbEnabled, q } from "./db";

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

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

// ---------------------------------------------------------------------------
// JSON file backend: keyed by token hash, like the original store.

async function loadJson(): Promise<Record<string, Invitation>> {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, Invitation>;
  } catch {
    return {};
  }
}

async function saveJson(all: Record<string, Invitation>) {
  fs.mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// Postgres backend

interface InvRow {
  id: string; token_hash: string; org_id: string; email: string; role: Role;
  node_id: string | null; expires_at: Date; accepted_at: Date | null; revoked: boolean;
}

const toInv = (r: InvRow): Invitation & { tokenHash: string } => ({
  id: r.id,
  orgId: r.org_id,
  email: r.email,
  role: r.role,
  nodeId: r.node_id || undefined,
  expiresAt: new Date(r.expires_at).getTime(),
  acceptedAt: r.accepted_at ? new Date(r.accepted_at).getTime() : undefined,
  revoked: r.revoked,
  tokenHash: r.token_hash,
});

async function insertPg(token: string, inv: Invitation): Promise<void> {
  await q(
    `INSERT INTO invitations (id, token_hash, org_id, email, role, node_id, expires_at, accepted_at, revoked)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      inv.id, hash(token), inv.orgId, inv.email, inv.role, inv.nodeId ?? null,
      new Date(inv.expiresAt), inv.acceptedAt ? new Date(inv.acceptedAt) : null, inv.revoked ?? false,
    ],
  );
}

async function updatePg(tokenHash: string, patch: Partial<Invitation>): Promise<void> {
  await q(
    `UPDATE invitations SET accepted_at = COALESCE($2, accepted_at), revoked = COALESCE($3, revoked)
     WHERE token_hash = $1`,
    [
      tokenHash,
      patch.acceptedAt !== undefined ? new Date(patch.acceptedAt) : null,
      patch.revoked !== undefined ? patch.revoked : null,
    ],
  );
}

// ---------------------------------------------------------------------------
// Public API (backend chosen per call so tests can flip DATABASE_URL)

export async function createInvitation(
  orgId: string,
  input: { email: string; role: Role; nodeId?: string },
): Promise<{ token: string; invitation: Invitation }> {
  const org = await getOrg(orgId);
  const email = String(input.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("valid email required");
  if (input.role === "owner") throw new Error("owners cannot be invited — ask an existing owner");
  if (input.nodeId) {
    const data = await storeFor(orgId).load();
    const s = data.draft ?? Object.values(data.versions).at(-1) ?? null;
    if (!s || !s.nodes.some(n => n.id === input.nodeId)) throw new Error("unknown unit");
  }
  const token = crypto.randomBytes(24).toString("base64url");
  const invitation: Invitation = {
    id: crypto.randomUUID().slice(0, 8),
    orgId: org.id,
    email,
    role: input.role,
    nodeId: input.nodeId,
    expiresAt: Date.now() + TTL,
  };
  if (dbEnabled()) await insertPg(token, invitation);
  else {
    const all = await loadJson();
    all[hash(token)] = invitation;
    await saveJson(all);
  }
  return { token, invitation };
}

export async function listInvitations(orgId: string): Promise<(Invitation & { pending: boolean })[]> {
  if (dbEnabled()) {
    const rows = await q<InvRow>("SELECT * FROM invitations WHERE org_id = $1", [orgId]);
    return rows.map(r => {
      const i = toInv(r);
      return { ...i, pending: !i.acceptedAt && !i.revoked && i.expiresAt > Date.now() };
    });
  }
  return Object.values(await loadJson())
    .filter(i => i.orgId === orgId)
    .map(i => ({ ...i, pending: !i.acceptedAt && !i.revoked && i.expiresAt > Date.now() }));
}

export async function revokeInvitation(orgId: string, id: string): Promise<void> {
  if (dbEnabled()) {
    const rows = await q<InvRow>("SELECT * FROM invitations WHERE org_id = $1 AND id = $2", [orgId, id]);
    if (!rows.length) throw new Error("unknown invitation");
    await updatePg(rows[0].token_hash, { revoked: true });
    return;
  }
  const all = await loadJson();
  const entry = Object.entries(all).find(([, i]) => i.orgId === orgId && i.id === id);
  if (!entry) throw new Error("unknown invitation");
  entry[1].revoked = true;
  await saveJson(all);
}

// The accepting Google account must match the invited email exactly.
export async function acceptInvitation(token: string, email: string): Promise<{ orgId: string }> {
  const tokenHash = hash(token);
  let inv: (Invitation & { tokenHash?: string }) | undefined;
  if (dbEnabled()) {
    const rows = await q<InvRow>("SELECT * FROM invitations WHERE token_hash = $1", [tokenHash]);
    if (rows.length) inv = toInv(rows[0]);
  } else {
    inv = (await loadJson())[tokenHash];
  }
  if (!inv || inv.revoked || inv.acceptedAt || inv.expiresAt < Date.now()) {
    throw new Error("invitation is invalid or expired");
  }
  if (inv.email !== String(email).trim().toLowerCase()) {
    throw new Error(`this invitation is for ${inv.email}`);
  }
  const org = await getOrg(inv.orgId);
  const mine = org.members[inv.email] ?? [];
  if (!mine.some(m => m.role === inv.role && m.nodeId === inv.nodeId)) {
    org.members[inv.email] = [...mine, { role: inv.role, nodeId: inv.nodeId }];
    await saveOrg(org);
  }
  inv.acceptedAt = Date.now();
  if (dbEnabled()) await updatePg(tokenHash, { acceptedAt: inv.acceptedAt });
  else {
    const all = await loadJson();
    all[tokenHash] = { ...all[tokenHash], acceptedAt: inv.acceptedAt };
    await saveJson(all);
  }
  return { orgId: org.id };
}
