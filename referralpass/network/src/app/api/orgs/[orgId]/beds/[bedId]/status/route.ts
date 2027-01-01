import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { setBedStatus } from "@/lib/beds";
import { storeFor } from "@/lib/structure-store";

// A bed manager may only change beds inside their unit scope.
export const PATCH = route<{ orgId: string; bedId: string }>(async (req, { orgId, bedId }, body) => {
  const draft = (await storeFor(orgId).load()).draft;
  const nodeId = draft?.beds.find(b => b.id === bedId)?.nodeId;
  const { email } = await member(req, orgId, ["bed_manager", "owner", "admin"], { write: true, live: true, nodeId });
  return setBedStatus(orgId, bedId, text(body.status, "status"), email);
});
