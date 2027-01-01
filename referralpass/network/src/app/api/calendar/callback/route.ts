import { Denied, member } from "@/lib/auth";
import { exchange, open, seal } from "@/lib/calendar";
import { route } from "@/lib/http";
import { BASE, saveOrg } from "@/lib/store";

export const GET = route(async req => {
  const q = new URL(req.url).searchParams;
  const s = JSON.parse(open(q.get("state") ?? "")) as { orgId: string; email: string; exp: number };
  const { email, org } = await member(req, s.orgId, ["owner", "calendar_admin"], { write: true });
  if (email !== s.email || s.exp < Date.now()) throw new Denied("authorisation expired, try again");
  const t = await exchange(q.get("code") ?? "");
  if (!t.refresh_token) throw new Error("Google returned no refresh token");
  org.calendar = { refreshToken: seal(t.refresh_token), availability: [] };
  await saveOrg(org);
  return Response.redirect(`${BASE}/h/${org.id}`);
});
