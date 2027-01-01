// Google sign-in (Identity Platform) proves who someone is. Memberships and
// roles are read from the registry on every request, so removal takes effect
// at once. Suspended hospitals are read-only.
import { createAuth, sessionFromRequest } from "@referralpass/protocol";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { covers } from "./structure";
import { storeFor } from "./structure-store";
import { getOrg, type Membership, type Org, type Role } from "./store";

export const auth = createAuth({ secretEnv: "NETWORK_SESSION_SECRET", cookieName: "rp_network_session" });

export async function sessionFromIdToken(idToken: string): Promise<string> {
  if (!getApps().length) initializeApp({ projectId: process.env.NEXT_PUBLIC_GCP_PROJECT_ID });
  const t = await getAuth().verifyIdToken(idToken);
  if (!t.email || !t.email_verified || t.firebase.sign_in_provider !== "google.com") {
    throw new Error("a verified Google account is required");
  }
  return auth.cookieValue({ username: t.email.toLowerCase(), role: "user", exp: Date.now() + 8 * 3600e3 });
}

export class Denied extends Error {}

export function user(req: Request): string {
  const s = sessionFromRequest(req, auth);
  if (!s) throw new Denied("sign in required");
  return s.username;
}

export interface MemberContext {
  email: string;
  org: Org;
  memberships: Membership[];
}

// nodeId scopes the check: the caller must hold one of `roles` either
// hospital-wide or on a node that is `nodeId` or one of its ancestors.
export async function member(
  req: Request,
  orgId: string,
  roles?: Role[],
  opts: { nodeId?: string; write?: boolean; wide?: boolean; live?: boolean } = {},
): Promise<MemberContext> {
  const email = user(req);
  const org = await getOrg(orgId);
  // Suspended and rejected hospitals are read-only for staff writes.
  if (opts.write && (org.status === "suspended" || org.status === "rejected")) {
    throw new Denied(`hospital is ${org.status.replace("_", " ")}`);
  }
  const memberships = Object.hasOwn(org.members, email) ? org.members[email] : [];
  const allowed = memberships.filter(m => !roles || roles.includes(m.role));
  if (!allowed.length) throw new Denied("not permitted");
  if (opts.wide && !allowed.some(m => !m.nodeId)) throw new Denied("needs a hospital-wide role");
  if (opts.nodeId) {
    // Scope is checked against the draft when one exists (edits land there),
    // otherwise the latest published version.
    const data = await storeFor(orgId).load();
    const s = (opts.live ? null : data.draft) ?? Object.values(data.versions).at(-1) ?? null;
    const inScope = allowed.some(m => !m.nodeId || (s ? covers(s, m.nodeId, opts.nodeId!) : false));
    if (!inScope) throw new Denied("outside your unit");
  }
  return { email, org, memberships };
}

// True when any of the caller's memberships covers the given node.
export function inScope(memberships: Membership[], nodeId: string | undefined, s: import("./structure-types").Structure | null): boolean {
  if (!nodeId) return true;
  if (!s) return memberships.some(m => !m.nodeId);
  return memberships.some(m => !m.nodeId || covers(s, m.nodeId, nodeId));
}

export const isPlatformAdmin = (email: string) =>
  (process.env.PLATFORM_ADMINS || "").split(",").map(e => e.trim().toLowerCase()).includes(email);
