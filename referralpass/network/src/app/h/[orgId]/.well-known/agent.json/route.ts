import { capabilities, hospital } from "@/lib/agents";
import { route } from "@/lib/http";
import { getOrg } from "@/lib/store";

export const GET = route<{ orgId: string }>(async (_req, { orgId }) => {
  const { agent } = await hospital(orgId, { allowPending: true });
  const cap = await capabilities(orgId);
  return {
    ...agent.manifest,
    name: (await getOrg(orgId)).name,
    url: agent.url,
    publicKey: agent.publicKey,
    services: cap.services,
    bedCategories: cap.bedCategories,
    serviceCapabilities: cap.serviceCapabilities,
    schemaVersion: cap.schemaVersion,
  };
});
