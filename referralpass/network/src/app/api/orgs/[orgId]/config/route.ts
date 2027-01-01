import { member } from "@/lib/auth";
import { list, route } from "@/lib/http";
import { BASE, orgs, orgUrl, ROLES, saveOrg, type Role } from "@/lib/store";

export const GET = route<{ orgId: string }>((req, { orgId }) => {
  const { org } = member(req, orgId);
  return {
    name: org.name, status: org.status, services: org.services, partners: org.partners,
    members: org.members, agentUrl: orgUrl(org.id),
    calendar: org.calendar && { availability: org.calendar.availability, coordination: org.calendar.coordination },
  };
});

// Stages 4, 5 and 7: services, partners and staff.
export const POST = route<{ orgId: string }>((req, { orgId }, body) => {
  const { org } = member(req, orgId, ["owner", "admin"]);
  if (body.services) org.services = list(body.services).map(s => s.toLowerCase());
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
    const { email, roles } = body.member as { email?: string; roles?: string[] };
    const who = String(email ?? "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(who)) throw new Error("valid email required");
    const next = list(roles).filter((r): r is Role => (ROLES as readonly string[]).includes(r));
    if (next.includes("owner") || org.members[who]?.includes("owner")) {
      if (!org.members[member(req, orgId).email].includes("owner")) throw new Error("only an owner can change owners");
    }
    if (next.length) org.members[who] = next;
    else delete org.members[who];
    if (!Object.values(org.members).some(r => r.includes("owner"))) throw new Error("an owner is required");
  }
  saveOrg(org);
  return { ok: true };
});
