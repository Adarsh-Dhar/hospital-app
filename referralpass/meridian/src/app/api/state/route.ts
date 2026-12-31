import { requireRole, unauthorized } from "@/lib/auth";
import { receiverView } from "@/lib/core";

export async function GET() {
  const s = await requireRole();
  if (!s) return unauthorized();
  return Response.json(receiverView());
}
