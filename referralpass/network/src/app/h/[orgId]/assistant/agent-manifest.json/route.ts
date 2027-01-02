import { assistantOrg, partnerOrigins } from "@/lib/assistant";
import { agentManifest } from "@/lib/assistant-gen";
import { getOrg } from "@/lib/store";

export const dynamic = "force-dynamic";

// Public manifest: the runtime fetches it with credentials omitted, and it
// only describes the hospital's public assistant surface.
export async function GET(_req: Request, ctx: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await ctx.params;
  const org = await assistantOrg(orgId);
  await getOrg(orgId);
  return Response.json(agentManifest(org, partnerOrigins(org.partners)), {
    headers: { "cache-control": "no-store" },
  });
}
