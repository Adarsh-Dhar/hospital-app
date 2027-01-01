import { Denied, isPlatformAdmin, user } from "@/lib/auth";
import { route } from "@/lib/http";
import { orgs } from "@/lib/store";

// Platform admin: every hospital, so verified ones can be suspended and
// rejected ones reconsidered — not just the pending queue.
export const GET = route(async req => {
  const email = user(req);
  if (!isPlatformAdmin(email)) throw new Denied("platform administrator required");
  const rank = { pending_verification: 0, rejected: 1, suspended: 2, verified: 3 } as const;
  return Object.values(await orgs())
    .sort((a, b) => rank[a.status] - rank[b.status])
    .map(o => ({
      id: o.id,
      name: o.name,
      legalName: o.legalName,
      registrationNo: o.registrationNo,
      city: o.city,
      domain: o.domain,
      status: o.status,
      createdAt: o.createdAt,
      verification: o.verification ?? [],
    }));
});
