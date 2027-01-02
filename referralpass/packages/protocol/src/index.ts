// Shared ReferralPass protocol: identity, signed /a2a messages, hash-chained audit,
// JSON state store and staff sessions. Ported from the original zero-dependency
// lib.js so both Next.js apps enforce the same rules.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type Json = Record<string, unknown>;

export interface AuditEntry {
  at: string;
  event: string;
  detail: Json;
  prev: string;
  hash: string;
}

export interface AgentState {
  transfers: Record<string, Json>;
  audit: AuditEntry[];
  seen: Record<string, number>;
  [key: string]: unknown;
}

export interface SignedMessage {
  from: string;
  to: string;
  type: string;
  body: Json;
  at: number;
  nonce: string;
  re: string;
  sig: string;
}

export interface AgentManifest {
  role?: string;
  protocol?: string;
  services?: string[];
  [key: string]: unknown;
}

export class HttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

export interface AgentContext {
  dir: string;
  name: string;
  url: string;
  state: AgentState;
  publicKey: string;
  manifest: AgentManifest;
  save(): void;
  // Resolves once every persistence write queued by save() has settled.
  // Rejects with the first write failure so callers can refuse to
  // acknowledge state that is not yet durable.
  flush(): Promise<void>;
  log(event: string, detail?: Json): void;
  intact(): boolean;
  sign(to: string, type: string, body: Json, re?: string, flags?: { quiet?: boolean }): SignedMessage;
  verify(msg: SignedMessage, peers: string | string[], flags?: { quiet?: boolean }): Promise<SignedMessage>;
  getJSON<T = unknown>(url: string, init?: RequestInit & { timeoutMs?: number }): Promise<T>;
}

export interface CreateAgentOptions {
  dir: string;
  name: string;
  port: number;
  init?: Partial<AgentState>;
  // Preloaded state (e.g. from a database). When given it replaces both the
  // state.json file and `init`; pair it with `onSave` for durable persistence.
  state?: AgentState;
  // Called on every save() instead of writing state.json. May return a
  // Promise; the write is tracked so flush() can await it and surface
  // failures. The in-memory state remains authoritative for the process
  // lifetime.
  onSave?: (state: AgentState) => void | Promise<void>;
  // Called for every inbound signed message that passes verification, before
  // dispatch. Used to mirror the message inbox into durable storage; the
  // receiver's nonce check remains the replay guard.
  onMessage?: (msg: SignedMessage) => void;
  manifest: AgentManifest;
  env?: NodeJS.ProcessEnv;
}

export const QUASI = new Set(["transfer.status", "transfer.state"]);

function messageBytes(m: Omit<SignedMessage, "sig">): Buffer {
  return Buffer.from(JSON.stringify([m.from, m.to, m.type, m.body, m.at, m.nonce, m.re]));
}

export function createAgent(opts: CreateAgentOptions): AgentContext {
  const env = opts.env ?? process.env;
  const data = env.DATA_DIR || path.join(opts.dir, "data");
  fs.mkdirSync(data, { recursive: true });
  const kf = path.join(data, "key.pem");
  const sf = path.join(data, "state.json");

  // Signing key comes from PRIVATE_KEY_PEM (env/.env) when set; otherwise a key.pem is
  // generated once on disk. The public half is served in /.well-known/agent.json.
  let key: crypto.KeyObject;
  if (env.PRIVATE_KEY_PEM) {
    key = crypto.createPrivateKey(env.PRIVATE_KEY_PEM);
  } else {
    if (!fs.existsSync(kf)) {
      fs.writeFileSync(kf, crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    }
    key = crypto.createPrivateKey(fs.readFileSync(kf));
  }
  const publicKey = crypto.createPublicKey(key).export({ type: "spki", format: "pem" }).toString();

  const state = (opts.state
    ?? (fs.existsSync(sf)
      ? JSON.parse(fs.readFileSync(sf, "utf8"))
      : { transfers: {}, audit: [], seen: {}, ...opts.init })) as AgentState;
  state.transfers ??= {};
  state.audit ??= [];
  state.seen ??= {};

  const url = env.PUBLIC_URL || `http://localhost:${opts.port}`;

  // Persistence writes queued by save(), tracked so flush() can await them.
  // A rejected write never blocks later saves: each promise settles on its
  // own and flush() reports the first failure after everything has drained.
  const pending = new Set<Promise<void>>();
  // Rejected writes are remembered here until a flush() reports them: a save
  // can settle — and leave `pending` — before flush() ever runs, and its
  // failure must still fail the next flush rather than be acknowledged as
  // durable. Each flush() reports one outstanding failure (shift), so every
  // recorded failure is surfaced exactly once.
  const failedWrites: unknown[] = [];
  const save = () => {
    if (opts.onSave) {
      // Snapshot: the write may execute after later mutations, so it must
      // see the state as of this save, not the live object.
      const snapshot = JSON.parse(JSON.stringify(state)) as AgentState;
      let p: Promise<void>;
      try {
        p = Promise.resolve(opts.onSave(snapshot));
      } catch (e) {
        p = Promise.reject(e);
      }
      pending.add(p);
      p.then(
        () => pending.delete(p),
        (e: unknown) => {
          pending.delete(p);
          failedWrites.push(e);
        },
      );
      // Errors are reported through flush(); keep the rejection handled so a
      // save outside a flush()ing request cannot crash the process.
      p.catch(() => {});
    } else {
      fs.writeFileSync(sf, JSON.stringify(state, null, 1));
    }
  };
  const flush = async () => {
    for (;;) {
      if (!pending.size) break;
      await Promise.allSettled([...pending]);
    }
    if (failedWrites.length) throw failedWrites.shift();
  };
  // Canonical JSON for hashing: Postgres jsonb (agent_states.state) does not
  // preserve object key order, so a plain JSON.stringify of `detail` would
  // produce a different hash after a restart and break intact() verification.
  // Sorting keys recursively makes the hash stable across storage round-trips.
  const canon = (v: unknown): string =>
    JSON.stringify(v, (_k, val) =>
      val && typeof val === "object" && !Array.isArray(val)
        ? Object.fromEntries(Object.keys(val as Record<string, unknown>).sort().map(k => [k, (val as Record<string, unknown>)[k]]))
        : val);
  const hash = (e: AuditEntry) =>
    crypto.createHash("sha256").update(canon([e.at, e.event, e.detail, e.prev])).digest("hex");
  // Entries written before canonical hashing used plain JSON.stringify.
  // intact() accepts either so chains that straddle the upgrade still verify;
  // new entries are always canonical.
  const hashLegacy = (e: AuditEntry) =>
    crypto.createHash("sha256").update(JSON.stringify([e.at, e.event, e.detail, e.prev])).digest("hex");
  const log = (event: string, detail: Json = {}) => {
    const e: AuditEntry = {
      at: new Date().toISOString(),
      event,
      detail,
      prev: state.audit.at(-1)?.hash || "",
      hash: "",
    };
    e.hash = hash(e);
    state.audit.push(e);
    save();
  };
  const intact = () =>
    state.audit.every((e, i) =>
      (e.hash === hash(e) || e.hash === hashLegacy(e)) &&
      e.prev === (i ? state.audit[i - 1].hash : ""));

  const sign = (to: string, type: string, body: Json, re = "", flags?: { quiet?: boolean }): SignedMessage => {
    const m = { from: url, to, type, body, at: Date.now(), nonce: crypto.randomUUID(), re };
    const sig = crypto.sign(null, messageBytes(m), key).toString("base64");
    // quiet: the caller runs outside the agent-state lock (outbound peer
    // call) and records the audit entry itself once the reply is applied.
    if (!flags?.quiet && !QUASI.has(type)) log("message.sent", { id: body.id, type, body });
    return { ...m, sig };
  };

  // Trust only allow-listed peers; the key is fetched only after the sender passes the list.
  // Peer manifests are cached briefly: every signed message would otherwise cost an extra
  // HTTP round-trip, which dominates latency on a loaded dev server.
  const peerKeys = new Map<string, { publicKey: string; at: number }>();
  const peerKey = async (peer: string): Promise<string> => {
    const hit = peerKeys.get(peer);
    if (hit && Date.now() - hit.at < 60e3) return hit.publicKey;
    const man = await getJSON<{ publicKey: string }>(`${peer}/.well-known/agent.json`, { timeoutMs: 15000 });
    peerKeys.set(peer, { publicKey: man.publicKey, at: Date.now() });
    return man.publicKey;
  };
  const verify = async (msg: SignedMessage, peers: string | string[], flags?: { quiet?: boolean }): Promise<SignedMessage> => {
    const peer = [peers].flat().find(p => p === msg.from);
    if (!peer || msg.to !== url) throw new Error("untrusted sender or wrong recipient");
    const peerPub = await peerKey(peer);
    const { sig, ...rest } = msg;
    const ok = crypto.verify(null, messageBytes(rest), peerPub, Buffer.from(sig, "base64"));
    if (!ok) throw new Error("bad signature");
    if (Math.abs(Date.now() - msg.at) > 60000) throw new Error("message too old");
    opts.onMessage?.(msg);
    if (!flags?.quiet && !QUASI.has(msg.type)) log("message.verified", { id: msg.body.id, type: msg.type });
    return msg;
  };

  const getJSON = async <T = unknown>(u: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> => {
    const { timeoutMs = 5000, ...rest } = init;
    const r = await fetch(u, { ...rest, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    let j: { error?: string } | null;
    try {
      j = (await r.json()) as { error?: string } | null;
    } catch {
      throw new HttpError("invalid JSON response", r.status);
    }
    if (!j || typeof j !== "object") throw new HttpError("invalid JSON response", r.status);
    if (!r.ok) throw new HttpError(j.error || String(r.status), r.status);
    return j as T;
  };

  return {
    dir: opts.dir,
    name: opts.name,
    url,
    state,
    publicKey,
    manifest: opts.manifest,
    save,
    flush,
    log,
    intact,
    sign,
    verify,
    getJSON,
  };
}

// ---------------------------------------------------------------------------
// Staff sessions. Users come from AUTH_USERS (JSON): [{username, role,
// passwordHash}] where passwordHash is "salt:hash" from hashPassword().
// The separator avoids "$" because Next.js expands $VAR when loading .env.
// Sessions are HMAC-signed cookies; SESSION_SECRET signs them.

export interface AuthUser {
  username: string;
  role: string;
  salt: string;
  hash: string;
}

export function hashPassword(password: string, salt = crypto.randomBytes(16).toString("hex")): string {
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

export interface Session {
  username: string;
  role: string;
  exp: number;
}

export interface Auth {
  users(): AuthUser[];
  login(username: string, password: string): string | null;
  readCookie(cookieHeader: string | null): Session | null;
  cookieValue(session: Session): string;
  cookieName: string;
}

export function createAuth(opts: { usersEnv?: string; secretEnv?: string; cookieName?: string; env?: NodeJS.ProcessEnv }): Auth {
  const env = opts.env ?? process.env;
  const cookieName = opts.cookieName ?? "rp_session";
  const users = (): AuthUser[] => {
    try {
      const raw = env[opts.usersEnv ?? "AUTH_USERS"];
      const list = raw ? (JSON.parse(raw) as { username: string; role: string; passwordHash: string }[]) : [];
      return list.map(u => {
        const [salt, hash] = u.passwordHash.split(":");
        return { username: u.username, role: u.role, salt, hash };
      });
    } catch {
      return [];
    }
  };
  // Resolved on use so `next build` works without secrets; production never falls back.
  const signValue = (payload: string) => {
    const secret = env[opts.secretEnv ?? "SESSION_SECRET"] || (env.NODE_ENV === "production" ? "" : "dev-only-insecure-secret");
    if (!secret) throw new Error("session secret is not configured");
    return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  };
  return {
    users,
    login(username, password) {
      const user = users().find(u => u.username === username);
      if (!user || !verifyPassword(password, `${user.salt}:${user.hash}`)) return null;
      const session: Session = { username: user.username, role: user.role, exp: Date.now() + 12 * 3600e3 };
      const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
      return `${payload}.${signValue(payload)}`;
    },
    readCookie(header) {
      const raw = header?.split(";").map(c => c.trim()).find(c => c.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
      if (!raw) return null;
      const [payload, sig] = raw.split(".");
      if (!payload || !sig) return null;
      const a = Buffer.from(signValue(payload));
      const b = Buffer.from(sig);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      try {
        const session = JSON.parse(Buffer.from(payload, "base64url").toString()) as Session;
        return session.exp > Date.now() ? session : null;
      } catch {
        return null;
      }
    },
    cookieValue(session) {
      const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
      return `${payload}.${signValue(payload)}`;
    },
    cookieName,
  };
}

// ---------------------------------------------------------------------------
// Shared HTTP helpers for the Next.js API routes. They only use the
// Request/Response web APIs, so each app's route files stay one-liners and the
// per-hospital files only hold env mapping, agent config and domain logic.

export function unauthorized(): Response {
  return Response.json({ error: "sign in required" }, { status: 401 });
}

export function sessionFromRequest(req: Request, auth: Auth): Session | null {
  return auth.readCookie(req.headers.get("cookie"));
}

export function requireSession(req: Request, auth: Auth, roles?: string[]): Session | null {
  const s = sessionFromRequest(req, auth);
  return s && (!roles || roles.includes(s.role)) ? s : null;
}

function sessionCookie(auth: Auth, value: string, maxAge: number): string {
  return `${auth.cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

export async function handleLogin(auth: Auth, req: Request): Promise<Response> {
  const { username, password } = (await req.json().catch(() => ({}))) as {
    username?: string;
    password?: string;
  };
  const token = username && password ? auth.login(username, password) : null;
  if (!token) return Response.json({ error: "wrong username or password" }, { status: 401 });
  return Response.json({ ok: true }, { headers: { "set-cookie": sessionCookie(auth, token, 12 * 3600) } });
}

export function handleLogout(auth: Auth): Response {
  return Response.json({ ok: true }, { headers: { "set-cookie": sessionCookie(auth, "", 0) } });
}

export function handleMe(auth: Auth, req: Request): Response {
  const s = sessionFromRequest(req, auth);
  return s ? Response.json({ user: { username: s.username, role: s.role } }) : unauthorized();
}

// ---------------------------------------------------------------------------
// Server-side LLM config for the browser assistant. The key still ends up in
// the browser (same as BYOK), but the operator can keep it in .env instead of
// pasting it into each hospital's AI settings panel.

export interface LlmConfig {
  key: string;
  router: string;
  model: string;
}

const LLM_PROVIDERS: { prefixes: string[]; router: string; model: string }[] = [
  // AI Studio now issues "AQ." keys; older keys start with "AIza".
  { prefixes: ["AIza", "AQ."], router: "https://generativelanguage.googleapis.com/v1beta/openai", model: "models/gemini-3.8-flash" },
  { prefixes: ["gsk_"], router: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b" },
  { prefixes: ["sk-or-"], router: "https://openrouter.ai/api/v1", model: "google/gemma-4-31b-it:free" },
  { prefixes: ["sk-ant-"], router: "https://api.anthropic.com/v1", model: "claude-sonnet-4-6" },
  { prefixes: ["sk-proj-", "sk-svcacct-"], router: "https://api.openai.com/v1", model: "gpt-5.5" },
  // Otari EU keys start with "otk_v1_eu_" and must hit the EU gateway (checked first).
  { prefixes: ["otk_v1_eu_"], router: "https://eu.api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash" },
  { prefixes: ["otk_"], router: "https://api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash" },
];

const LLM_KEY_ENVS = [
  "LLM_API_KEY",
  "GOOGLE_AI_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OTARI_API_KEY",
];

export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env, hospitalKeyEnv?: string): LlmConfig | null {
  const candidates = [...(hospitalKeyEnv ? [hospitalKeyEnv] : []), ...LLM_KEY_ENVS];
  const key = candidates.map(name => (env[name] || "").trim()).find(Boolean) || "";
  if (!key) return null;
  const provider = LLM_PROVIDERS.find(p => p.prefixes.some(prefix => key.startsWith(prefix)));
  const router = (env.LLM_ROUTER || "").trim() || provider?.router || "";
  const model = (env.LLM_MODEL || "").trim() || provider?.model || "";
  return { key, router, model };
}
