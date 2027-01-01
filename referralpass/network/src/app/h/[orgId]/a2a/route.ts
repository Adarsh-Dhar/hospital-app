import { hospital } from "@/lib/agents";
import { route } from "@/lib/http";
import type { SignedMessage } from "@referralpass/protocol";

// Trust comes from the Ed25519 signature and this hospital's partner list.
export const POST = route<{ orgId: string }>(async (_req, { orgId }, body) =>
  (await hospital(orgId, { allowPending: true })).receive.handleA2A(body as unknown as SignedMessage),
);
