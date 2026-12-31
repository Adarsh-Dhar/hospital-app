import { agent } from "@/lib/agent";
import { requireRole, unauthorized } from "@/lib/auth";

export async function GET() {
  const s = await requireRole();
  if (!s) return unauthorized();
  return Response.json({
    transfers: Object.values(agent.state.transfers),
    audit: agent.state.audit.slice(-200),
    auditIntact: agent.intact(),
  });
}
