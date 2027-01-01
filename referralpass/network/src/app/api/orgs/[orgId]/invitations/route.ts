import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { BASE } from "@/lib/store";
import { createInvitation, listInvitations } from "@/lib/invitations";
import type { Role } from "@/lib/store";
import { ROLES } from "@/lib/store";

const ADMINS = ["owner", "admin"] as const;

export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  await member(req, orgId, [...ADMINS], { wide: true });
  return { invitations: await listInvitations(orgId) };
});

// Create an invitation. There is no email sender: return the link for the
// admin to copy and share.
export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  await member(req, orgId, [...ADMINS], { write: true, wide: true });
  const role = String(body.role ?? "") as Role;
  if (!(ROLES as readonly string[]).includes(role)) throw new Error("unknown role");
  const { token, invitation } = await createInvitation(orgId, {
    email: text(body.email, "email"),
    role,
    nodeId: body.nodeId ? String(body.nodeId) : undefined,
  });
  return { ok: true, id: invitation.id, link: `${BASE}/invite?token=${token}`, expiresAt: invitation.expiresAt };
});
