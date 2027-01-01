import { auth, sessionFromIdToken } from "@/lib/auth";
import { route } from "@/lib/http";

export const POST = route(async (_req, _p, body) => {
  const token = await sessionFromIdToken(String(body.idToken ?? ""));
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return Response.json(
    { ok: true },
    { headers: { "set-cookie": `${auth.cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=28800${secure}` } },
  );
});

export const DELETE = route(async () => {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return Response.json(
    { ok: true },
    { headers: { "set-cookie": `${auth.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}` } },
  );
});
