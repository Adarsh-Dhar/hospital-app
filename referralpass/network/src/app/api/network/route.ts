import { capabilities } from "@/lib/agents";
import { orgs, orgUrl } from "@/lib/store";

export const dynamic = "force-dynamic";

// Public directory: verified hospitals with at least one published service.
export function GET() {
  return Response.json(
    Object.values(orgs())
      .filter(o => o.status === "verified" && o.services.length)
      .map(o => {
        const cap = capabilities(o.id);
        return {
          name: o.name,
          url: orgUrl(o.id),
          services: cap.services.length ? cap.services : o.services,
          bedCategories: cap.bedCategories,
          city: o.city,
        };
      }),
  );
}

