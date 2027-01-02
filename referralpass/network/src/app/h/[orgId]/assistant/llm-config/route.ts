import { llmConfigFromEnv } from "@referralpass/protocol";
import { member } from "@/lib/auth";

export const dynamic = "force-dynamic";

const VIEW = ["clinician", "coordinator", "bed_manager", "auditor", "owner", "admin"] as const;

// Hands the assistant its provider key/router/model from .env so operators do
// not have to paste the key into each browser's AI settings. Any hospital
// member may read it; the key is still delivered to the browser, same as a
// BYOK profile.
export async function GET(req: Request, ctx: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await ctx.params;
  try {
    await member(req, orgId, [...VIEW]);
  } catch {
    return Response.json({});
  }
  return Response.json(llmConfigFromEnv(process.env) ?? {});
}
