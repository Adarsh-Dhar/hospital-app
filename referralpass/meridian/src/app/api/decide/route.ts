import { auth, DECIDER_ROLES } from "@/lib/auth";
import { decide } from "@/lib/core";
import { requireSession, unauthorized } from "@referralpass/protocol";

// Clinician decisions only: accept, reject, ask, revoke, arrive, handover.
export async function POST(req: Request) {
  const session = requireSession(req, auth, DECIDER_ROLES);
  if (!session) return unauthorized();
  try {
    const { id, action, reason, specialistConfirmed } = (await req.json()) as {
      id?: string;
      action?: string;
      reason?: string;
      specialistConfirmed?: boolean;
    };
    if (!id || !action) throw new Error("id and action are required");
    // Attribution comes from the signed-in account, never from the request body.
    const t = await decide(id, action, session.username, reason ?? "", Boolean(specialistConfirmed));
    return Response.json({ ok: true, status: t.status });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
