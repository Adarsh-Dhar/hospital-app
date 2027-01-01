import { Denied, isPlatformAdmin, user } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { getOrg, saveOrg, type Org } from "@/lib/store";

// Platform operator verifies the licence/domain offline, then decides.
// Every decision needs a reason and is recorded in the org's history.
export const POST = route<{ orgId: string }>((req, { orgId }, body) => {
  const email = user(req);
  if (!isPlatformAdmin(email)) throw new Denied("platform administrator required");
  const org = getOrg(orgId);
  const decision = String(body.decision ?? (body.suspend ? "suspend" : "verify"));
  const reason = text(body.reason ?? "", "reason");
  const status: Org["status"] =
    decision === "verify" || decision === "reinstate" ? "verified"
    : decision === "reject" ? "pending_verification"
    : "suspended";
  if (decision === "reject" && org.status === "verified") throw new Error("suspend a verified hospital instead");
  org.status = status;
  org.verification = [
    ...(org.verification ?? []),
    { status, by: email, reason, at: Date.now() },
  ].slice(-50);
  saveOrg(org);
  return { status: org.status };
});
