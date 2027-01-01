import { hospital } from "@/lib/agents";
import { route } from "@/lib/http";
import { getOrg } from "@/lib/store";

export const GET = route<{ orgId: string }>((_req, { orgId }) => {
  const { agent } = hospital(orgId);
  return { ...agent.manifest, name: getOrg(orgId).name, url: agent.url, publicKey: agent.publicKey, services: getOrg(orgId).services };
});
