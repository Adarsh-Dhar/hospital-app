import { createAuth } from "@referralpass/protocol";

// Hospital-specific auth config; the shared session/cookie logic lives in
// @referralpass/protocol and the route handlers are one-liners.
export const auth = createAuth({
  usersEnv: "NORTHSTAR_AUTH_USERS",
  secretEnv: "NORTHSTAR_SESSION_SECRET",
  cookieName: "rp_northstar_session",
});

export const SESSION_ROLES = ["referrer", "admin"];
