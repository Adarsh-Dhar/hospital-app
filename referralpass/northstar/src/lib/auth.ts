import { createAuth } from "@referralpass/protocol";
import { cookies } from "next/headers";

export const auth = createAuth({
  usersEnv: "NORTHSTAR_AUTH_USERS",
  secretEnv: "NORTHSTAR_SESSION_SECRET",
  cookieName: "rp_northstar_session",
});

export interface SessionUser {
  username: string;
  role: string;
}

export async function sessionUser(): Promise<SessionUser | null> {
  const store = await cookies();
  const value = store.get(auth.cookieName)?.value;
  const s = value ? auth.readCookie(`${auth.cookieName}=${value}`) : null;
  return s ? { username: s.username, role: s.role } : null;
}

const ALL_ROLES = ["referrer", "admin"];

export async function requireRole(roles: string[] = ALL_ROLES): Promise<SessionUser | null> {
  const s = await sessionUser();
  return s && roles.includes(s.role) ? s : null;
}

export function unauthorized() {
  return Response.json({ error: "sign in required" }, { status: 401 });
}
