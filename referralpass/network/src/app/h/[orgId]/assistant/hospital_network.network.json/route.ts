import { assistantOrg } from "@/lib/assistant";
import { networkJson } from "@/lib/assistant-gen";

export const dynamic = "force-dynamic";

// Public agent graph: fetched with credentials omitted like the manifest.
export async function GET(_req: Request, ctx: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await ctx.params;
  return Response.json(networkJson(await assistantOrg(orgId)), {
    headers: { "cache-control": "no-store" },
  });
}
