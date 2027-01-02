import { bridgeManifest } from "@/lib/assistant-gen";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(bridgeManifest(), { headers: { "cache-control": "no-store" } });
}
