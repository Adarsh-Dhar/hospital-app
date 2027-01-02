import { assistantOrg } from "@/lib/assistant";
import { siteActionsJs } from "@/lib/assistant-gen";
import { getOrg } from "@/lib/store";

export const dynamic = "force-dynamic";

// Public module: which actions actually run is gated twice — site.js only
// lets the visitor's roles into __RP_ASSISTANT_ACTIONS__, and the transfers
// API re-authorises every call with the session cookie.
export async function GET(_req: Request, ctx: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await ctx.params;
  await getOrg(orgId);
  return new Response(siteActionsJs(await assistantOrg(orgId)), {
    headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
  });
}
