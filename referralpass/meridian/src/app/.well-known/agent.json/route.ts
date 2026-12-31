import { agent } from "@/lib/agent";

export async function GET() {
  return Response.json({
    name: agent.name ?? "Meridian Regional Specialist",
    url: agent.url,
    publicKey: agent.publicKey,
    ...agent.manifest,
  });
}
