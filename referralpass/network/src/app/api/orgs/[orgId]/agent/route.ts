import { capabilities, hospital } from "@/lib/agents";
import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { agentConfigVersions, getAgentConfig, putAgentConfig } from "@/lib/v2db";

const ADMINS = ["owner", "admin"] as const;

// Agent configuration: instructions, model choice and the capability set the
// agent advertises. Every write is versioned; the live manifest stays derived
// from the published structure so partners always see current truth.
export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  await member(req, orgId, [...ADMINS, "auditor"]);
  const [config, versions, caps] = await Promise.all([
    getAgentConfig(orgId),
    agentConfigVersions(orgId, 10),
    capabilities(orgId),
  ]);
  return { config, versions, advertised: caps };
});

export const PUT = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const { email } = await member(req, orgId, [...ADMINS], { write: true, wide: true });
  const config = await putAgentConfig(orgId, {
    instructions: body.instructions !== undefined ? String(body.instructions).slice(0, 4000) : undefined,
    model: body.model !== undefined && body.model !== "" ? String(body.model).slice(0, 120) : undefined,
    manifest: body.manifest && typeof body.manifest === "object" ? body.manifest as Record<string, unknown> : undefined,
  }, email);
  void hospital(orgId, { allowPending: true }).catch(() => undefined);
  return { ok: true, config };
});
