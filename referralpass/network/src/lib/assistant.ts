// Builds the per-hospital assistant bundle data: the org's public identity,
// published capabilities, partner hospitals and stored agent config. The
// generated files live under /h/[orgId]/assistant/ (see assistant-gen.ts).
import { capabilities, partnerReceivers } from "./agents";
import { getAgentConfig } from "./v2db";
import { getOrg } from "./store";
import type { AssistantOrg, AssistantPartner } from "./assistant-gen";

export async function assistantOrg(orgId: string): Promise<AssistantOrg> {
  const [org, caps, config, receivers] = await Promise.all([
    getOrg(orgId),
    capabilities(orgId).catch(() => null),
    getAgentConfig(orgId).catch(() => null),
    partnerReceivers(orgId).catch(() => []),
  ]);
  const partners: AssistantPartner[] = receivers
    .filter(r => typeof r.url === "string" && r.url)
    .map(r => ({ name: String(r.name || r.url), url: String(r.url) }));
  return {
    id: org.id,
    name: org.name,
    services: caps?.services ?? org.services ?? [],
    bedCategories: caps?.bedCategories ?? [],
    partners,
    instructions: config?.instructions || undefined,
    model: config?.model || undefined,
  };
}

// Origins allowed to call this hospital's action bridge: each partner
// hospital's assistant folder on whatever origin it is published.
export function partnerOrigins(partners: AssistantPartner[]): string[] {
  return [...new Set(partners.map(p => {
    try {
      return new URL(`${p.url.replace(/\/$/, "")}/assistant`).origin;
    } catch {
      return "";
    }
  }).filter(Boolean))];
}
