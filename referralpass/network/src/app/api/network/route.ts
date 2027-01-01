import { capabilities } from "@/lib/agents";
import { orgs, orgUrl } from "@/lib/store";

export const dynamic = "force-dynamic";

// Public directory: verified hospitals with at least one published service.
export async function GET() {
  const all = await orgs();
  return Response.json(
    await Promise.all(
      Object.values(all)
        .filter(o => o.status === "verified" && o.services.length)
        .map(async o => {
          const cap = await capabilities(o.id);
          return {
            name: o.name,
            url: orgUrl(o.id),
            services: cap.services.length ? cap.services : o.services,
            bedCategories: cap.bedCategories,
            city: o.city,
          };
        }),
    ),
  );
}
