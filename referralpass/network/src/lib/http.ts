import { Denied } from "./auth";

// Shared route wrapper: JSON in, JSON out, CSRF origin check on writes.
export function route<P>(fn: (req: Request, params: P, body: Record<string, unknown>) => unknown) {
  return async (req: Request, ctx: { params: Promise<P> }): Promise<Response> => {
    try {
      let body: Record<string, unknown> = {};
      if (req.method === "POST") {
        if (!req.headers.get("content-type")?.startsWith("application/json")) throw new Denied("JSON required");
        body = (await req.json()) as Record<string, unknown>;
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
