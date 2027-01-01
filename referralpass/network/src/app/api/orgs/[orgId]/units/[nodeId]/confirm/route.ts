import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { confirmUnit } from "@/lib/beds";

// Confirm every bed in a unit at once — the scalable answer to bed freshness.
export const POST = route<{ orgId: string; nodeId: string }>(async (req, { orgId, nodeId }) => {
  const { email } = await member(req, orgId, ["bed_manager", "owner", "admin"], { write: true, live: true, nodeId });
  return confirmUnit(orgId, nodeId, email);
});
