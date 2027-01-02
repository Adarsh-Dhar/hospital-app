// Durable per-hospital agent state. The protocol keeps transfers, the audit
// chain and replay nonces in memory for speed; this module mirrors every
// save() into Postgres so restarts and redeploys lose nothing, and projects
// the state into the queryable transfers/audit/nonces/transfer_participants
// tables. Falls back to the protocol's state.json when DATABASE_URL is unset.
//
// Writes are serialised per org on a promise chain: save() is synchronous in
// the protocol, so persistence is queued. The in-memory state stays
// authoritative within the process; Postgres is the recovery source.
import fs from "node:fs";
import path from "node:path";
import type { AgentState, AuditEntry, Json } from "@referralpass/protocol";
import { DATA } from "./store";
import { dbEnabled } from "./db";
import { q, tx } from "./db";

interface AgentStateRow { state: AgentState }

// Serialised write queues, one per org. `tails` is the never-rejecting chain
// tail that keeps later writes running after a failure; `pending` tracks the
// individual write promises so flushAgentState() can await them and report
// errors to callers.
const tails = new Map<string, Promise<void>>();
const pending = new Map<string, Set<Promise<void>>>();

// Returns a promise for THIS write: it resolves when the write commits and
// rejects when it fails, so callers (agent.flush -> API routes) can refuse
// to acknowledge state that is not durable. The chain itself never breaks —
// the next queued write runs regardless of this one's outcome.
function enqueue(orgId: string, fn: () => Promise<void>): Promise<void> {
  const prev = tails.get(orgId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  next.catch(e => console.error(`[agent-state] ${orgId} persist failed:`, (e as Error).message));
  let set = pending.get(orgId);
  if (!set) pending.set(orgId, (set = new Set()));
  set.add(next);
  const done = () => set.delete(next);
  next.then(done, done);
  tails.set(orgId, next.then(() => undefined, () => undefined));
  return next;
}

// ---------------------------------------------------------------------------
// Load

// Returns the persisted AgentState, or null when there is nothing to restore
// (caller then lets the protocol use its file/init defaults). A legacy
// state.json is imported on first read so no transfer records are lost.
export async function loadAgentState(orgId: string): Promise<AgentState | null> {
  if (!dbEnabled()) return null;
  const rows = await q<AgentStateRow>("SELECT state FROM agent_states WHERE org_id = $1", [orgId]);
  const st = rows[0]?.state;
  if (st && typeof st === "object") {
    st.transfers ??= {};
    st.audit ??= [];
    st.seen ??= {};
    return st as AgentState;
  }
  // One-time migration from the per-org state.json written by older builds.
  const sf = path.join(DATA, "orgs", orgId, "state.json");
  try {
    const legacy = JSON.parse(fs.readFileSync(sf, "utf8")) as AgentState;
    if (legacy && typeof legacy === "object") {
      legacy.transfers ??= {};
      legacy.audit ??= [];
      legacy.seen ??= {};
      enqueue(orgId, () => persistAgentState(orgId, legacy))
        .catch(() => { /* already logged by enqueue; migration retry next read */ });
      return legacy;
    }
  } catch { /* no legacy file */ }
  return null;
}

// ---------------------------------------------------------------------------
// Persist

// Peer org id is embedded in hospital URLs (/h/ORG-xxxx); used for the
// participants projection. Unknown peers stay NULL rather than guessed.
const peerOrg = (url: string | undefined): string | null => {
  const m = /\/h\/(ORG-[A-Za-z0-9]+)/.exec(url ?? "");
  return m?.[1] ?? null;
};

const asTransfer = (t: Json): {
  id: string; direction: string; peerUrl: string; status: string;
} | null => {
  const id = String(t.id ?? "");
  if (!id) return null;
  const direction = t.direction === "out" ? "out" : "in";
  return {
    id,
    direction,
    peerUrl: String(direction === "out" ? t.receiver : t.from ?? ""),
    status: String(t.status ?? ""),
  };
};

export function persistAgentState(orgId: string, state: AgentState): Promise<void> {
  if (!dbEnabled()) return Promise.resolve();
  return enqueue(orgId, async () => {
    const transfers = Object.values(state.transfers ?? {}) as Json[];
    const audit = (state.audit ?? []) as AuditEntry[];
    const seen = Object.entries(state.seen ?? {}) as [string, number][];
    await tx(async query => {
      await query(
        `INSERT INTO agent_states(org_id, state, updated_at) VALUES ($1,$2,now())
         ON CONFLICT(org_id) DO UPDATE SET state=$2, updated_at=now()`,
        [orgId, JSON.stringify(state)],
      );
      for (const raw of transfers) {
        const t = asTransfer(raw);
        if (!t) continue;
        await query(
          `INSERT INTO transfers(org_id, id, peer_url, direction, status, body, version)
           VALUES ($1,$2,$3,$4,$5,$6,1)
           ON CONFLICT(org_id, id) DO UPDATE SET peer_url=$3, direction=$4, status=$5, body=$6, version=transfers.version+1`,
          [orgId, t.id, t.peerUrl, t.direction, t.status, JSON.stringify(raw)],
        );
        // Both participants: this hospital (role receiver for 'in', sender
        // for 'out') and the peer.
        const selfRole = t.direction === "out" ? "sender" : "receiver";
        const peerRole = t.direction === "out" ? "receiver" : "sender";
        await query(
          `INSERT INTO transfer_participants(org_id, transfer_id, peer_org_id, peer_url, role)
           VALUES ($1,$2,NULL,$3,$4) ON CONFLICT DO NOTHING`,
          [orgId, t.id, "", selfRole],
        );
        await query(
          `INSERT INTO transfer_participants(org_id, transfer_id, peer_org_id, peer_url, role)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
          [orgId, t.id, peerOrg(t.peerUrl), t.peerUrl, peerRole],
        );
      }
      // Audit is append-only: seq is the entry's position in the chain, so a
      // re-sync of the same prefix is a no-op via ON CONFLICT. Entries whose
      // detail carries a transfer id are also projected into the
      // per-transfer event log.
      const transferIds = new Set(transfers.map(t => String(t.id ?? "")).filter(Boolean));
      for (const [i, e] of audit.entries()) {
        await query(
          `INSERT INTO audit(org_id, seq, at, event, detail, prev, hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(org_id, seq) DO NOTHING`,
          [orgId, i + 1, new Date(e.at), e.event, JSON.stringify(e.detail ?? {}), e.prev ?? "", e.hash ?? ""],
        );
        const tid = String(e.detail?.id ?? "");
        if (tid && transferIds.has(tid)) {
          await query(
            `INSERT INTO transfer_events(org_id, transfer_id, seq, at, event, detail)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
            [orgId, tid, i + 1, new Date(e.at), e.event, JSON.stringify(e.detail ?? {})],
          );
        }
      }
      for (const [nonce, at] of seen) {
        await query(
          `INSERT INTO nonces(org_id, nonce, seen_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
          [orgId, nonce, new Date(at)],
        );
      }
    });
  });
}

// Mirror one verified inbound message into message_inbox. The (org_id, nonce)
// primary key makes this idempotent — replayed messages are already refused
// by the receiver's nonce check, and a duplicate insert is a no-op anyway.
export function recordInboxMessage(orgId: string, nonce: string, transferId: string, msgType: string): void {
  if (!dbEnabled() || !nonce) return;
  // The inbox mirror is best-effort: the nonce replay guard in agent state is
  // the authoritative check, so a failed mirror write is logged, not thrown.
  enqueue(orgId, async () => {
    await q(
      `INSERT INTO message_inbox(org_id, nonce, transfer_id, msg_type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [orgId, nonce, transferId || null, msgType],
    );
  }).catch(() => { /* logged by enqueue */ });
}

// Replace the contents of a live AgentState object with the latest persisted
// snapshot, in place so existing references (the agent's closures) stay valid.
// Used under the per-org state lock so a process never mutates a stale copy.
export async function reloadAgentState(orgId: string, state: AgentState): Promise<void> {
  if (!dbEnabled()) return;
  const fresh = await loadAgentState(orgId);
  if (!fresh) return;
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, fresh);
}

// Wait for every queued write (one org, or all) to settle, then throw the
// first failure if any write was rejected. Used by tests and graceful
// shutdown; request paths should prefer agent.flush() which is scoped to the
// saves issued by that request's mutations.
export async function flushAgentState(orgId?: string): Promise<void> {
  const ids = orgId ? [orgId] : [...new Set([...tails.keys(), ...pending.keys()])];
  const errors: unknown[] = [];
  for (const id of ids) {
    for (;;) {
      const set = pending.get(id);
      if (!set || !set.size) break;
      const results = await Promise.allSettled([...set]);
      for (const r of results) if (r.status === "rejected") errors.push(r.reason);
    }
  }
  if (errors.length) throw errors[0];
}
