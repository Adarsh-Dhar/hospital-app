import { requireRole, unauthorized } from "@/lib/auth";
import { requestTransfer } from "@/lib/core";
import type { Json } from "@referralpass/protocol";

export async function POST(req: Request) {
  const s = await requireRole();
  if (!s) return unauthorized();
  try {
    const t = await requestTransfer((await req.json()) as Json);
    return Response.json({ ok: true, id: t.id, status: t.status, missing: t.missing });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
