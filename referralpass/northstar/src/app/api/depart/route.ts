import { requireRole, unauthorized } from "@/lib/auth";
import { depart, viewTransfer } from "@/lib/core";

export async function POST(req: Request) {
  const s = await requireRole();
  if (!s) return unauthorized();
  try {
    const { id, etaMinutes } = (await req.json()) as { id?: string; etaMinutes?: number };
    if (!id || !Number.isFinite(etaMinutes)) throw new Error("id and etaMinutes are required");
    const t = await depart(id, Number(etaMinutes));
    return Response.json({ ok: true, ...viewTransfer(t) });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
