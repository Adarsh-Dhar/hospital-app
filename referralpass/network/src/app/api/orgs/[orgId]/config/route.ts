import { member } from "@/lib/auth";
import { list, route } from "@/lib/http";
import { BASE, orgs, orgUrl, ROLES, saveOrg, type Membership, type Role } from "@/lib/store";

export const GET = route<{ orgId: string }>((req, { orgId }) => {
  const { org } = member(req, orgId);
  return {
    name: org.name, status: org.status, services: org.services, partners: org.partners,
    members: org.members, agentUrl: orgUrl(org.id), createdAt: org.createdAt,
    calendar: org.calendar && { availability: org.calendar.availability, coordination: org.calendar.coordination },
  };
});

// Partners, role changes and removals. Services come from the published
// structure; new staff join through invitations, not direct adds.
export const POST = route<{ orgId: string }>((req, { orgId }, body) => {
  const { email: actor, org } = member(req, orgId, ["owner", "admin"], { write: true, wide: true });
  if (body.partners) {
    // Only known agents may be partners, so nobody can point the server at an arbitrary URL.
    const known = new Set([
      ...Object.values(orgs()).filter(o => o.status === "verified").map(o => orgUrl(o.id)),
      ...(process.env.EXTERNAL_PEERS || "").split(",").filter(Boolean),
    ]);
    const partners = list(body.partners);
    const bad = partners.find(p => !known.has(p));
    if (bad) throw new Error(`unknown partner on ${BASE}: ${bad}`);
    org.partners = partners;
  }
  if (body.member) {
    const { email, roles, nodeId } = body.member as { email?: string; roles?: string[]; nodeId?: string };
    const who = String(email ?? "").trim().toLowerCase();
    if (!Object.hasOwn(org.members, who)) throw new Error("use an invitation to add staff");
    const next: Membership[] = list(roles)
      .filter((r): r is Role => (ROLES as readonly string[]).includes(r))
      .map(role => ({ role, nodeId: nodeId || undefined }));
    const wasOwner = org.members[who].some(m => m.role === "owner");
    const isOwner = next.some(m => m.role === "owner");
    if ((wasOwner || isOwner) && !org.members[actor].some(m => m.role === "owner")) {
      throw new Error("only an owner can change owners");
    }
    if (next.length) org.members[who] = next;
    else delete org.members[who];
    if (!Object.values(org.members).some(ms => ms.some(m => m.role === "owner"))) {
      throw new Error("an owner is required");
    }
  }
  saveOrg(org);
  return { ok: true };
});
