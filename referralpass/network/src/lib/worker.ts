// Retry worker: polls every verified or re-verifying hospital's outgoing
// referrals so pending requests, cancellations and status updates are pushed
// even while staff are not looking.
// Started lazily by hospital(); the global guard survives Next.js hot reloads.
import { hospital } from "./agents";
import { orgs } from "./store";

const g = globalThis as { __rpWorker?: boolean };

export function ensureWorker() {
  if (g.__rpWorker) return;
  g.__rpWorker = true;
  const ms = Number(process.env.POLL_MS || 5000);
  setInterval(() => {
    void (async () => {
      for (const org of Object.values(await orgs())) {
        if (org.status !== "verified" && org.status !== "pending_verification") continue;
        (await hospital(org.id, { allowPending: true }))
          .refer.retryPending()
          .catch((e: unknown) => console.log(`[worker] ${org.id} retry failed:`, (e as Error).message));
      }
    })();
  }, ms).unref();
}
