import { Denied, isPlatformAdmin, user } from "@/lib/auth";
import { route } from "@/lib/http";
import { orgs } from "@/lib/store";

// Platform admin: hospitals awaiting verification or suspended.
export const GET = route(req => {
  const email = user(req);
  if (!isPlatformAdmin(email)) throw new Denied("platform administrator required");
  return Object.values(orgs())
    .filter(o => o.status !== "verified")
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
