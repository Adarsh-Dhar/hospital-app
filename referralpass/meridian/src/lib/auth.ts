import { createAuth } from "@referralpass/protocol";

// Hospital-specific auth config; the shared session/cookie logic lives in
// @referralpass/protocol and the route handlers are one-liners.
export const auth = createAuth({
  usersEnv: "MERIDIAN_AUTH_USERS",
  secretEnv: "MERIDIAN_SESSION_SECRET",
  cookieName: "rp_meridian_session",
});

export const SESSION_ROLES = ["clinician", "admin"];
// Only clinicians decide; administrators manage but never accept a patient.
export const DECIDER_ROLES = ["clinician"];
