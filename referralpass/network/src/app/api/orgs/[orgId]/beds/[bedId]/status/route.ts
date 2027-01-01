import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { setBedStatus } from "@/lib/beds";
import { storeFor } from "@/lib/structure-store";

// A bed manager may only change beds inside their unit scope.
export const PATCH = route<{ orgId: string; bedId: string }>((req, { orgId, bedId }, body) => {
  const draft = storeFor(orgId).load().draft;
  const nodeId = draft?.beds.find(b => b.id === bedId)?.nodeId;
  const { email } = member(req, orgId, ["bed_manager", "owner", "admin"], { write: true, live: true, nodeId });
  return setBedStatus(orgId, bedId, text(body.status, "status"), email);
});
