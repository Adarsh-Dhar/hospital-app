import { requireRole, unauthorized } from "@/lib/auth";
import { sendInfo, viewTransfer } from "@/lib/core";

export async function POST(req: Request) {
  const s = await requireRole();
  if (!s) return unauthorized();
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
