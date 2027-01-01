import { llmConfigFromEnv } from "@referralpass/protocol";

// Hands the assistant its provider key/router/model from .env so operators do
// not have to paste the key into each browser's AI settings. The key is still
// delivered to the browser, same as a BYOK profile.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(llmConfigFromEnv(process.env, "NORTHSTAR_LLM_API_KEY") ?? {});
}
