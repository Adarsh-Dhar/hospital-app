// One agent per hospital, generated from its registry record: own key, own
// state, own published structure and own partner allow-list. Each hospital
// both receives referrals (bed-level capacity from its structure) and sends
// them (the shared referrer workflow).
import path from "node:path";
import { createAgent, type AgentContext } from "@referralpass/protocol";
import { createReceiver } from "@referralpass/protocol/receiver";
import { createReferrer, type ReceiverInfo } from "@referralpass/protocol/referrer";
import { PROTOCOL_SCHEMA_VERSION } from "@referralpass/protocol/vocab";
import { bedCapacity } from "./beds";
import { bedCategories as catsOf, hospitalServices, nodePath, servicesAt } from "./structure";
import { storeFor, published } from "./structure-store";
import { codeResolver } from "./v2db";
import { DATA, getOrg, orgUrl } from "./store";
import { dbEnabled, lockPool } from "./db";
import { loadAgentState, persistAgentState, recordInboxMessage, reloadAgentState } from "./transferdb";
import { putAgentKey } from "./v2db";
import { ensureWorker } from "./worker";

type Hospital = {
  agent: AgentContext;
  receive: ReturnType<typeof createReceiver>;
  refer: ReturnType<typeof createReferrer>;
};

// The cache stores the build PROMISE, not the finished Hospital: two
// concurrent hospital() calls for a new org must share one agent. Caching
// the object only after the async build would let both callers miss, each
// construct its own agent/state, and the loser's stale snapshots would keep
// overwriting agent_states — a lost-update regression no lock can prevent.
const g = globalThis as { __hospitals?: Map<string, Promise<Hospital>> };
const cache = (g.__hospitals ??= new Map());

// Partner manifests are fetched live so service/bed changes propagate without
// a restart. partners[] only ever holds URLs from the verified directory.
export async function partnerReceivers(orgId: string): Promise<ReceiverInfo[]> {
  const org = await getOrg(orgId);
  return Promise.all(
    org.partners.map(async url => {
      const m = await fetch(`${url}/.well-known/agent.json`, {
        signal: AbortSignal.timeout(15000),
      })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
      return {
        name: String(m?.name ?? url),
        url,
        services: Array.isArray(m?.services) ? m.services.map(String) : [],
        bedCategories: Array.isArray(m?.bedCategories) ? m.bedCategories.map(String) : [],
        schemaVersion: Number(m?.schemaVersion) || undefined,
        serviceCapabilities:
          m?.serviceCapabilities && typeof m.serviceCapabilities === "object"
            ? (m.serviceCapabilities as Record<string, unknown>)
            : undefined,
      } as ReceiverInfo;
    }),
  );
}

export async function hospital(orgId: string, opts: { allowPending?: boolean } = {}): Promise<Hospital> {
  const org = await getOrg(orgId);
  // Suspended hospitals keep a live agent so staff can still view transfers;
  // the receiver refuses state-changing messages and member({write}) blocks
  // staff writes, which makes suspension read-only rather than invisible.
  // Re-verification keeps the agent live for existing transfers only; the
  // receiver refuses brand-new referral requests until verification completes.
  const live = org.status === "verified" || org.status === "suspended" || (opts.allowPending && org.status === "pending_verification");
  if (!live) {
    throw new Error("hospital is not verified");
  }
  ensureWorker();
  let p = cache.get(orgId);
  if (!p) {
    p = (async (): Promise<Hospital> => {
      // With Postgres configured the transfer ledger/audit/nonces live there;
      // state.json remains the fallback for DATABASE_URL-less development.
      const persisted = dbEnabled() ? await loadAgentState(orgId) : null;
      const agent = createAgent({
        dir: process.cwd(),
        name: org.name,
        port: 4003,
        state: persisted ?? undefined,
        onSave: dbEnabled() ? (s) => persistAgentState(orgId, s) : undefined,
        onMessage: dbEnabled()
          ? (m) => recordInboxMessage(orgId, m.nonce, String(m.body?.id ?? ""), m.type)
          : undefined,
        env: {
          ...process.env,
          PUBLIC_URL: orgUrl(org.id),
          DATA_DIR: path.join(DATA, "orgs", org.id),
          PRIVATE_KEY_PEM: "",
        },
        manifest: { role: "referrer+receiver", protocol: "referralpass/0.1", schemaVersion: PROTOCOL_SCHEMA_VERSION },
      });
      const receive = createReceiver(agent, {
        provider: bedCapacity(agent, orgId),
        services: () => getOrg(orgId).then(o => o.services),
        peers: () => getOrg(orgId).then(o => o.partners),
        readOnly: () => getOrg(orgId).then(o => o.status === "suspended"),
        acceptingRequests: () => getOrg(orgId).then(o => o.status === "verified"),
      });
      // Outbox locking: the referrer prepares and applies each outbound
      // exchange under the per-org agent-state lock, but the peer HTTP call
      // between those steps runs unlocked. Holding the lock across the call
      // deadlocks when two hospitals refer to each other simultaneously.
      const refer = createReferrer(agent, {
        receivers: () => partnerReceivers(orgId),
        locked: <T,>(fn: () => T | Promise<T>) => withAgentLock(orgId, async () => fn(), { allowPending: true }),
      });
      const h: Hospital = { agent, receive, refer };
      // Record the signing identity reference (public half only; private key
      // material stays in key.pem / PRIVATE_KEY_PEM, never in the database).
      if (dbEnabled()) {
        void putAgentKey({ keyId: "ed25519-1", kind: "signing", publicKey: agent.publicKey }, orgId)
          .catch(e => console.error(`[agent-key] ${orgId}:`, (e as Error).message));
      }
      return h;
    })();
    cache.set(orgId, p);
    // A failed build must not poison the cache for later requests.
    p.catch(() => {
      if (cache.get(orgId) === p) cache.delete(orgId);
    });
  }
  return p;
}

// Per-service capability codes a partner may require: the union of bed
// capabilities across every bed that can serve the service. Local capability
// codes never leave the hospital.
export async function serviceCapabilities(orgId: string, s: import("./structure-types").Structure): Promise<Record<string, string[]>> {
  const resolve = await codeResolver(orgId);
  const out: Record<string, Set<string>> = {};
  for (const svc of hospitalServices(s, resolve)) {
    const caps = new Set<string>();
    for (const bed of s.beds) {
      if (!bed.active) continue;
      const path = nodePath(s, bed.nodeId);
      if (!path.length || !path.every(n => n.active)) continue;
      if (!servicesAt(s, bed.nodeId).map(resolve).includes(svc)) continue;
      for (const c of bed.capabilities ?? []) if (!c.startsWith("local:")) caps.add(c);
    }
    out[svc] = caps;
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
}

// ---------------------------------------------------------------------------
// Cross-process agent-state lock.
//
// Each process caches one agent per hospital, but agent_states in Postgres is
// the shared truth. Every state-changing operation therefore runs inside a
// session-level Postgres advisory lock: reload the latest snapshot, mutate,
// persist, await the writes, then release. Two app instances can no longer
// hold divergent copies of the same hospital's ledger.
//
// pg_try_advisory_lock + retry is used instead of the blocking variant so a
// waiting request never parks a pooled connection indefinitely; the waiters
// live on a dedicated lock pool (see db.ts) that the mutation itself never
// needs, which makes lock-holder starvation impossible.

const LOCK_KEY = (orgId: string) => `agent-state:${orgId}`;
const LOCK_TIMEOUT_MS = Number(process.env.AGENT_LOCK_TIMEOUT_MS || 30000);
const LOCK_RETRY_MS = 75;

// In-process serializer for agent-state mutations, one queue per org. This
// is deliberately NOT v2db's withOrgLock: agent operations hold this for
// the whole reload -> mutate -> peer-call -> persist cycle, and inTx()
// sections for the same org must stay runnable inside it (reserve ->
// reserveHolds) as well as independently (ops routes) without queueing
// behind peer HTTP latency. The Postgres advisory lock below provides the
// cross-process half of the same guarantee.
const agentMutex = new Map<string, Promise<unknown>>();
function withAgentMutex<T>(orgId: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = agentMutex.get(orgId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  agentMutex.set(orgId, next.then(() => undefined, () => undefined));
  return next;
}

async function acquireOrgLock(client: import("pg").PoolClient, orgId: string): Promise<void> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    const r = await client.query<{ pg_try_advisory_lock: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1))",
      [LOCK_KEY(orgId)],
    );
    if (r.rows[0]?.pg_try_advisory_lock) return;
    if (Date.now() >= deadline) throw new Error(`timed out waiting for hospital state lock (${orgId})`);
    await new Promise(r2 => setTimeout(r2, LOCK_RETRY_MS));
  }
}

// Run fn(h) as the only mutator of this hospital's agent state. The latest
// persisted state is reloaded under the lock before fn runs, every save fn
// triggers is flushed before the lock is released, and a flush failure fails
// the request — a transfer is never acknowledged as durable when it is not.
// When fn throws, pending writes are still flushed first so partial changes
// (e.g. a recorded replay nonce) are not lost.
export async function withAgentLock<T>(
  orgId: string,
  fn: (h: Hospital) => Promise<T>,
  opts: { allowPending?: boolean } = {},
): Promise<T> {
  const h = await hospital(orgId, opts);
  const run = async (): Promise<T> => {
    if (dbEnabled()) await reloadAgentState(orgId, h.agent.state);
    let result: T | undefined;
    let opError: unknown;
    let failed = false;
    try {
      result = await fn(h);
    } catch (e) {
      opError = e;
      failed = true;
    }
    const flushError = await h.agent.flush().then(() => undefined, (e: unknown) => e);
    if (failed) {
      if (flushError) console.error(`[agent-state] ${orgId} flush after failed op:`, (flushError as Error).message);
      throw opError;
    }
    if (flushError) throw flushError;
    return result as T;
  };
  if (!dbEnabled()) return withAgentMutex(orgId, run);
  // Serialize per org inside the process before touching Postgres: without
  // this, N concurrent requests for one org would each hold a lock-pool
  // connection while retrying, and the winner's nested peer call (which
  // needs a second lock connection for the other hospital) could find the
  // pool exhausted — a self-inflicted deadlock.
  return withAgentMutex(orgId, async () => {
    const client = await lockPool().connect();
    let locked = false;
    try {
      await acquireOrgLock(client, orgId);
      locked = true;
      return await run();
    } finally {
      if (locked) {
        await client
          .query("SELECT pg_advisory_unlock(hashtext($1))", [LOCK_KEY(orgId)])
          .catch(e => console.error(`[agent-state] ${orgId} unlock failed:`, (e as Error).message));
      }
      client.release();
    }
  });
}

// Fresh capability data for the public manifest/directory: derived from the
// latest published structure on every call, never cached.
export async function capabilities(orgId: string) {
  const s = await published(storeFor(orgId));
  const org = await getOrg(orgId);
  const resolve = s ? await codeResolver(orgId) : undefined;
  const services = s ? hospitalServices(s, resolve) : org.services;
  return {
    services,
    bedCategories: s ? catsOf(s, resolve) : [],
    serviceCapabilities: s ? await serviceCapabilities(orgId, s) : {},
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
  };
}
