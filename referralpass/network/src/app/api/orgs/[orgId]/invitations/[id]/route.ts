import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { revokeInvitation } from "@/lib/invitations";

export const DELETE = route<{ orgId: string; id: string }>(async (req, { orgId, id }) => {
  await member(req, orgId, ["owner", "admin"], { write: true, wide: true });
  await revokeInvitation(orgId, id);
  return { ok: true };
});
