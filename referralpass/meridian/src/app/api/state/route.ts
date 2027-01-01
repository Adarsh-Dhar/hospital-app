import { auth, SESSION_ROLES } from "@/lib/auth";
import { receiverView } from "@/lib/core";
import { requireSession, unauthorized } from "@referralpass/protocol";

export async function GET(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  return Response.json(await receiverView());
}
