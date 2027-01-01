import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { setBedStatus } from "@/lib/beds";
import { published, storeFor } from "@/lib/structure-store";

// A bed manager may only change beds inside their unit scope. The bed's unit
// comes from the published structure: an unpublished draft move must not
// change who is allowed to update the bed's live status.
export const PATCH = route<{ orgId: string; bedId: string }>(async (req, { orgId, bedId }, body) => {
  const s = await published(storeFor(orgId));
  const nodeId = s?.beds.find(b => b.id === bedId)?.nodeId;
  const { email } = await member(req, orgId, ["bed_manager", "owner", "admin"], { write: true, live: true, nodeId });
  return setBedStatus(orgId, bedId, text(body.status, "status"), email);
});
