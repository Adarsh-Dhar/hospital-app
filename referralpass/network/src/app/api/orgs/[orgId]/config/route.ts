import { member } from "@/lib/auth";
import { list, route, text } from "@/lib/http";
import { BASE, orgs, orgUrl, ROLES, saveOrg, type Membership, type Role } from "@/lib/store";
import { storeFor } from "@/lib/structure-store";

export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  const { org, memberships } = await member(req, orgId);
  // The member list and hospital details are staff data: only hospital-wide
  // owners/admins may read them. Calendar settings also go to calendar_admin.
  const admin = memberships.some(m => !m.nodeId && (m.role === "owner" || m.role === "admin"));
  const calendarAdmin = admin || memberships.some(m => m.role === "calendar_admin");
  return {
    name: org.name, status: org.status, services: org.services, partners: org.partners,
    members: admin ? org.members : {},
    agentUrl: orgUrl(org.id), createdAt: org.createdAt, timezone: org.timezone,
    details: admin
      ? { legalName: org.legalName, registrationNo: org.registrationNo, city: org.city, domain: org.domain }
      : undefined,
    calendar: calendarAdmin && org.calendar ? { availability: org.calendar.availability, coordination: org.calendar.coordination } : undefined,
  };
});

// Partners, role changes and removals. Services come from the published
// structure; new staff join through invitations, not direct adds.
export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const { email: actor, org } = await member(req, orgId, ["owner", "admin"], { write: true, wide: true });
  if (body.partners) {
    // Only known agents may be partners, so nobody can point the server at an arbitrary URL.
    const known = new Set([
      ...Object.values(await orgs()).filter(o => o.status === "verified").map(o => orgUrl(o.id)),
      ...(process.env.EXTERNAL_PEERS || "").split(",").filter(Boolean),
    ]);
    const partners = list(body.partners);
    if (partners.includes(orgUrl(org.id))) throw new Error("a hospital cannot partner with itself");
    const bad = partners.find(p => !known.has(p));
    if (bad) throw new Error(`unknown partner on ${BASE}: ${bad}`);
    org.partners = partners;
  }
  // Hospital details. Changing the legal name or registration number sends a
  // verified hospital back through verification: partners approved the old
  // identity, not the new one.
  if (body.details) {
    const d = body.details as Record<string, unknown>;
    const next = {
      name: d.name !== undefined ? text(String(d.name), "name") : org.name,
      legalName: d.legalName !== undefined ? text(String(d.legalName), "legalName") : org.legalName,
      registrationNo: d.registrationNo !== undefined ? text(String(d.registrationNo), "registrationNo") : org.registrationNo,
      city: d.city !== undefined ? text(String(d.city), "city") : org.city,
      domain: d.domain !== undefined ? text(String(d.domain), "domain").toLowerCase() : org.domain,
    };
    if (Object.values(await orgs()).some(o => o.id !== org.id && o.registrationNo.toLowerCase() === next.registrationNo.toLowerCase())) {
      throw new Error("registration number already registered");
    }
    const identityChanged =
      next.legalName.toLowerCase() !== org.legalName.toLowerCase() ||
      next.registrationNo.toLowerCase() !== org.registrationNo.toLowerCase();
    Object.assign(org, next);
    if (identityChanged && org.status === "verified") {
      org.status = "pending_verification";
      org.verification = [
        ...(org.verification ?? []),
        { status: "pending_verification" as const, by: actor, reason: "hospital details changed — re-verification required", at: Date.now() },
      ].slice(-50);
    }
  }
  // Hospital time zone: opening hours, nursing shifts and on-call windows
  // are evaluated in this zone, not the server's.
  if (body.timezone !== undefined) {
    const tz = text(String(body.timezone ?? ""), "timezone");
    if (tz) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
      } catch {
        throw new Error(`unknown time zone: ${tz}`);
      }
    }
    org.timezone = tz || undefined;
  }
  if (body.member) {
    const m = body.member as {
      email?: string; roles?: string[]; nodeId?: string;
      memberships?: { role?: string; nodeId?: string }[];
    };
    const who = String(m.email ?? "").trim().toLowerCase();
    if (!Object.hasOwn(org.members, who)) throw new Error("use an invitation to add staff");
    let next: Membership[];
    if (Array.isArray(m.memberships)) {
      // Per-membership scopes: a clinician may cover ICU while also holding a
      // hospital-wide auditor role, for example.
      next = m.memberships
        .map(x => ({ role: String(x?.role ?? "") as Role, nodeId: x?.nodeId ? String(x.nodeId) : undefined }))
        .filter(x => (ROLES as readonly string[]).includes(x.role));
      const scoped = [...new Set(next.map(x => x.nodeId).filter((x): x is string => !!x))];
      if (scoped.length) {
        const data = await storeFor(orgId).load();
        const s = data.draft ?? Object.values(data.versions).at(-1) ?? null;
        const bad = scoped.find(id => !s?.nodes.some(n => n.id === id));
        if (bad) throw new Error("unknown unit");
      }
    } else {
      const { roles, nodeId } = m;
      next = list(roles)
        .filter((r): r is Role => (ROLES as readonly string[]).includes(r))
        .map(role => ({ role, nodeId: nodeId || undefined }));
    }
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
  await saveOrg(org);
  return { ok: true };
});
