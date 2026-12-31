import { handleA2A } from "@/lib/core";
import type { SignedMessage } from "@referralpass/protocol";

// Signed agent-to-agent endpoint. The body is a signed message from Northstar;
// replies are signed transfer.state messages. No session required — trust comes
// from the Ed25519 signature, not a login.
export async function POST(req: Request) {
  try {
    const msg = (await req.json()) as SignedMessage;
    const reply = await handleA2A(msg);
    return Response.json(reply);
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
