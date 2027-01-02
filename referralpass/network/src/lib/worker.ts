// Retry worker: polls every verified or re-verifying hospital's outgoing
// referrals so pending requests, cancellations and status updates are pushed
// even while staff are not looking.
// Started lazily by hospital(); the global guard survives Next.js hot reloads.
// Each org's retry runs under the same agent-state lock as API mutations so
// a worker in one process cannot overwrite a newer ledger held by another.
import { hospital, withAgentLock } from "./agents";
import { dbEnabled, lockPool } from "./db";
import { orgs } from "./store";

const g = globalThis as { __rpWorker?: boolean; __rpWorkerBusy?: boolean };
const LEADER_KEY = "referralpass:retry-worker";

export function ensureWorker() {
  if (g.__rpWorker) return;
  g.__rpWorker = true;
  const ms = Number(process.env.POLL_MS || 5000);
  setInterval(() => {
    // setInterval does not await: without this guard a slow sweep (peer
    // timeouts) overlaps the next tick and two sweeps can hold different
    // hospitals' agent locks while calling each other — a cross-org
    // deadlock that only the peer timeout resolves.
    if (g.__rpWorkerBusy) return;
    void (async () => {
      // With several app instances, only one should run the retry sweep:
      // two instances retrying opposite directions simultaneously is the
      // most reliable way to form an agent-lock cycle. A session-level
      // Postgres advisory lock elects the leader without extra infrastructure.
      let leader: import("pg").PoolClient | null = null;
      if (dbEnabled()) {
        leader = await lockPool().connect();
        const r = await leader.query<{ pg_try_advisory_lock: boolean }>(
          "SELECT pg_try_advisory_lock(hashtext($1))",
          [LEADER_KEY],
        );
        if (!r.rows[0]?.pg_try_advisory_lock) {
          leader.release();
          return;
        }
      }
      g.__rpWorkerBusy = true;
      try {
        for (const org of Object.values(await orgs())) {
          if (org.status !== "verified" && org.status !== "pending_verification") continue;
          // Lock per transfer, not per sweep: retryOne runs each exchange as
          // prepare -> peer call -> apply, so the agent-state lock is never
          // held across the peer HTTP request and one unreachable peer costs
          // a single ask timeout instead of the whole retry loop.
          const ids = await withAgentLock(org.id, async h => h.refer.pendingRetryIds(), { allowPending: true })
            .catch((e: unknown) => {
              console.log(`[worker] ${org.id} pending scan failed:`, (e as Error).message);
              return [] as string[];
            });
          for (const id of ids) {
            await hospital(org.id, { allowPending: true })
              .then(h => h.refer.retryOne(id))
              .catch((e: unknown) => console.log(`[worker] ${org.id}/${id} retry failed:`, (e as Error).message));
          }
        }
      } finally {
        g.__rpWorkerBusy = false;
        if (leader) {
          await leader
            .query("SELECT pg_advisory_unlock(hashtext($1))", [LEADER_KEY])
            .catch(() => {});
          leader.release();
        }
      }
    })().catch((e: unknown) => console.log("[worker] sweep failed:", (e as Error).message));
  }, ms).unref();
}
