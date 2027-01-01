import { auth, SESSION_ROLES } from "@/lib/auth";
import { sendInfo, viewTransfer } from "@/lib/core";
import { requireSession, unauthorized } from "@referralpass/protocol";

export async function POST(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  try {
    const { id, consentRef, report } = (await req.json()) as {
      id?: string;
      consentRef?: string;
      report?: string;
    };
    if (!id) throw new Error("id is required");
    const t = await sendInfo(id, consentRef ?? "", report ?? "");
    return Response.json({ ok: true, ...viewTransfer(t) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
