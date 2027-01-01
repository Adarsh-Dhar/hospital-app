// Google sign-in (Identity Platform) proves who someone is. Membership and roles
// are read from the registry on every request, so removal takes effect at once.
import { createAuth, sessionFromRequest } from "@referralpass/protocol";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getOrg, type Org, type Role } from "./store";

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

export function member(req: Request, orgId: string, roles?: Role[]): { email: string; org: Org } {
  const email = user(req);
  const org = getOrg(orgId);
  const mine = Object.hasOwn(org.members, email) ? org.members[email] : [];
  if (!mine.length || (roles && !roles.some(r => mine.includes(r)))) throw new Denied("not permitted");
  return { email, org };
}

export const isPlatformAdmin = (email: string) =>
  (process.env.PLATFORM_ADMINS || "").split(",").map(e => e.trim().toLowerCase()).includes(email);
