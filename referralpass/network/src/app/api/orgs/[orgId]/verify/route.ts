import { Denied, isPlatformAdmin, user } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { getOrg, saveOrg, type Org } from "@/lib/store";

// Platform operator verifies the licence/domain offline, then decides.
// Every decision needs a reason and is recorded in the org's history.
// Unknown decisions are refused: a typo must never suspend a hospital.
const NEXT: Record<string, Org["status"]> = {
  verify: "verified",
  reinstate: "verified",
  reject: "rejected",
  suspend: "suspended",
};

// Which statuses each decision may be taken from.
const FROM: Record<string, Org["status"][]> = {
  verify: ["pending_verification", "rejected"],
  reinstate: ["suspended"],
  reject: ["pending_verification"],
  suspend: ["verified"],
};

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const email = user(req);
  if (!isPlatformAdmin(email)) throw new Denied("platform administrator required");
  const org = await getOrg(orgId);
  const decision = String(body.decision ?? (body.suspend ? "suspend" : "verify"));
  const status = NEXT[decision];
  if (!status) throw new Error("unknown decision — use verify, reject, suspend or reinstate");
  if (!FROM[decision].includes(org.status)) {
    throw new Error(`cannot ${decision} a ${org.status} hospital`);
  }
  const reason = text(body.reason ?? "", "reason");
  org.status = status;
  org.verification = [
    ...(org.verification ?? []),
    { status, by: email, reason, at: Date.now() },
  ].slice(-50);
  await saveOrg(org);
  return { status: org.status };
});
