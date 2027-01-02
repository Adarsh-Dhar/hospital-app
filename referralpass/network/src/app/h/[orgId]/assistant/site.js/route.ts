import { assistantOrg } from "@/lib/assistant";
import { allowedActions, siteJs } from "@/lib/assistant-gen";
import { member } from "@/lib/auth";
import { getOrg } from "@/lib/store";

export const dynamic = "force-dynamic";

const VIEW = ["clinician", "coordinator", "bed_manager", "auditor", "owner", "admin"] as const;

// site.js is a module script, so the session cookie rides along: bake the
// caller's role-filtered action set into it. Signed-out visitors get the
// read-only set; every call is still authorised server-side.
export async function GET(req: Request, ctx: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await ctx.params;
  const org = await getOrg(orgId);
  let roles: string[] = [];
  try {
    const { memberships } = await member(req, orgId, [...VIEW]);
    roles = memberships.map(m => m.role);
  } catch {
    roles = [];
  }
  const allowed = allowedActions(roles).filter(a => a !== "decide_transfer" || org.status !== "suspended");
  return new Response(siteJs(await assistantOrg(orgId), allowed), {
    headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" },
  });
}
