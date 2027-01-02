import { linksJson } from "@/lib/assistant-gen";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(linksJson(), { headers: { "cache-control": "no-store" } });
}
