import { Denied } from "./auth";
import { BASE } from "./store";

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Shared route wrapper: JSON in, JSON out. Write methods parse a JSON body
// and must come from our own origin when the browser sends an Origin header
// (signed server-to-server calls carry none and are still allowed).
export function route<P>(fn: (req: Request, params: P, body: Record<string, unknown>) => unknown) {
  return async (req: Request, ctx: { params: Promise<P> }): Promise<Response> => {
    try {
      if (WRITES.has(req.method)) {
        const origin = req.headers.get("origin");
        if (origin && origin !== new URL(BASE).origin) throw new Denied("cross-origin write refused");
      }
      let body: Record<string, unknown> = {};
      if (WRITES.has(req.method) && req.headers.get("content-type")?.startsWith("application/json")) {
        body = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
      }
      const out = await fn(req, await ctx.params, body);
      return out instanceof Response ? out : Response.json(out);
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: e instanceof Denied ? 403 : 400 });
    }
  };
}

export const text = (v: unknown, name: string): string => {
  const s = String(v ?? "").trim();
  if (!s || s.length > 200) throw new Error(`${name} is required (max 200 characters)`);
  return s;
};

export const list = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map(x => String(x).trim()).filter(Boolean))].slice(0, 50) : [];
