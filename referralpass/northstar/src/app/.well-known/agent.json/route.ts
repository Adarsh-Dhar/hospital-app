import { agent } from "@/lib/agent";

export async function GET() {
  return Response.json({
    name: agent.name ?? "Northstar District General",
    url: agent.url,
    publicKey: agent.publicKey,
    ...agent.manifest,
  });
}
