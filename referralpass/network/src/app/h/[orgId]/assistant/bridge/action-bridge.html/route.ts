import { actionBridgeHtml } from "@/lib/assistant-gen";

export const dynamic = "force-dynamic";

// Static bridge page; the manifest and actions next to it are per-org.
export async function GET() {
  return new Response(actionBridgeHtml(), {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
