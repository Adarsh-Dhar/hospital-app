import { assistantOrg, partnerOrigins } from "@/lib/assistant";
import { bridgeActionsJs } from "@/lib/assistant-gen";

export const dynamic = "force-dynamic";

// Public module loaded inside the action-bridge frame (no staff session by
// design). It exposes only the read the CALLERS allow-list names.
export async function GET(_req: Request, ctx: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await ctx.params;
  const org = await assistantOrg(orgId);
  return new Response(bridgeActionsJs(org, partnerOrigins(org.partners)), {
    headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
  });
}
