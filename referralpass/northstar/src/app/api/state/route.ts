import { agent } from "@/lib/agent";
import { auth, SESSION_ROLES } from "@/lib/auth";
import { requireSession, unauthorized } from "@referralpass/protocol";

export async function GET(req: Request) {
  if (!requireSession(req, auth, SESSION_ROLES)) return unauthorized();
  return Response.json({
    transfers: Object.values(agent.state.transfers),
    audit: agent.state.audit.slice(-200),
    auditIntact: agent.intact(),
  });
}
