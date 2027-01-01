import { Denied, isPlatformAdmin, user } from "@/lib/auth";
import { listDocuments } from "@/lib/documents";
import { route } from "@/lib/http";
import { orgs } from "@/lib/store";

// Platform admin: every hospital, so verified ones can be suspended and
// rejected ones reconsidered — not just the pending queue.
export const GET = route(async req => {
  const email = user(req);
  if (!isPlatformAdmin(email)) throw new Denied("platform administrator required");
  const rank = { pending_verification: 0, rejected: 1, suspended: 2, verified: 3 } as const;
  const all = await orgs();
  return Promise.all(
    Object.values(all)
      .sort((a, b) => rank[a.status] - rank[b.status])
      .map(async o => ({
        id: o.id,
        name: o.name,
        legalName: o.legalName,
        registrationNo: o.registrationNo,
        city: o.city,
        domain: o.domain,
        status: o.status,
        createdAt: o.createdAt,
        verification: o.verification ?? [],
        documents: (await listDocuments(o.id)).map(d => ({
          id: d.id, name: d.name, size: d.size, uploadedBy: d.uploadedBy, at: d.at,
        })),
      })),
  );
});
