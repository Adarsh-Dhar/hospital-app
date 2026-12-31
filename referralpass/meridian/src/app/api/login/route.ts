import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";

export async function POST(req: Request) {
  const { username, password } = (await req.json().catch(() => ({}))) as {
    username?: string;
    password?: string;
  };
  const token = username && password ? auth.login(username, password) : null;
  if (!token) return Response.json({ error: "wrong username or password" }, { status: 401 });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(auth.cookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 12 * 3600,
  });
  return res;
}
