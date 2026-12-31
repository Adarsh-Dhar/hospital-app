import { sessionUser, unauthorized } from "@/lib/auth";

export async function GET() {
  const s = await sessionUser();
  if (!s) return unauthorized();
  return Response.json({ user: s });
}
