import { auth, SESSION_ROLES } from "@/lib/auth";
import { sendEta, viewTransfer } from "@/lib/core";
import { requireSession, unauthorized } from "@referralpass/protocol";

export async function POST(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  try {
    const { id, etaMinutes } = (await req.json()) as { id?: string; etaMinutes?: number };
    if (!id || !Number.isFinite(etaMinutes)) throw new Error("id and etaMinutes are required");
    const t = await sendEta(id, Number(etaMinutes));
    return Response.json({ ok: true, ...viewTransfer(t) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
