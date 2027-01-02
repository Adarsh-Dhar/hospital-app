import { withAgentLock } from "@/lib/agents";
import { route } from "@/lib/http";
import type { SignedMessage } from "@referralpass/protocol";

// Trust comes from the Ed25519 signature and this hospital's partner list.
// The whole message is applied under the per-org state lock so concurrent
// app instances cannot interleave ledger writes; persistence is awaited
// before the signed reply is returned.
export const POST = route<{ orgId: string }>(async (_req, { orgId }, body) =>
  withAgentLock(orgId, h => h.receive.handleA2A(body as unknown as SignedMessage), { allowPending: true }),
);
