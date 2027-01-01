import { Denied, isPlatformAdmin, user } from "@/lib/auth";
import { route } from "@/lib/http";
import { getOrg, saveOrg } from "@/lib/store";

// Stage 3: a platform operator checks the licence and domain offline, then sets status.
export const POST = route<{ orgId: string }>((req, { orgId }, body) => {
  if (!isPlatformAdmin(user(req))) throw new Denied("platform administrator required");
  const org = getOrg(orgId);
  org.status = body.suspend ? "suspended" : "verified";
  saveOrg(org);
  return { status: org.status };
});
