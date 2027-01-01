import { auth, SESSION_ROLES } from "@/lib/auth";
import { requestTransfer } from "@/lib/core";
import { requireSession, unauthorized, type Json } from "@referralpass/protocol";

export async function POST(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  try {
    const t = await requestTransfer((await req.json()) as Json);
    return Response.json({ ok: true, id: t.id, status: t.status, missing: t.missing });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
