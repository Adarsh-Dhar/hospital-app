import { auth, SESSION_ROLES } from "@/lib/auth";
import { setCapacity } from "@/lib/core";
import { requireSession, unauthorized } from "@referralpass/protocol";

export async function POST(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  try {
    const { bed, free } = (await req.json()) as { bed?: string; free?: number };
    if (!bed || free === undefined) throw new Error("bed and free are required");
    return Response.json(setCapacity(bed, Number(free)));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 400 });
  }
}
