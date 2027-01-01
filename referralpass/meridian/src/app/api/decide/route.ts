import { auth, SESSION_ROLES } from "@/lib/auth";
import { decide } from "@/lib/core";
import { requireSession, unauthorized } from "@referralpass/protocol";

// Clinician decisions only: accept, reject, ask, revoke, arrive, handover.
export async function POST(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  try {
    const { id, action, clinician, reason, specialistConfirmed } = (await req.json()) as {
      id?: string;
      action?: string;
      clinician?: string;
      reason?: string;
      specialistConfirmed?: boolean;
    };
    if (!id || !action) throw new Error("id and action are required");
    const t = decide(id, action, clinician ?? "", reason ?? "", Boolean(specialistConfirmed));
    return Response.json({ ok: true, status: t.status });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
