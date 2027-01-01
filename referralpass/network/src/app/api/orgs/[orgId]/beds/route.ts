import { hospital } from "@/lib/agents";
import { member } from "@/lib/auth";
import { listBeds } from "@/lib/beds";
import { route } from "@/lib/http";
import { covers } from "@/lib/structure";
import { published, storeFor } from "@/lib/structure-store";
import type { Structure } from "@/lib/structure-types";

const VIEW = ["clinician", "coordinator", "bed_manager", "auditor", "owner", "admin"] as const;

// Live bed board: published beds with status, freshness and holds.
export const GET = route<{ orgId: string }>((req, { orgId }) => {
  const { memberships, org } = member(req, orgId, [...VIEW]);
  const s = published(storeFor(orgId)) as Structure | null;
  const ms = memberships.filter(m => (VIEW as readonly string[]).includes(m.role));
  const out = listBeds(orgId) as { beds: { nodeId: string; [k: string]: unknown }[] };
  // Scoped members only see beds inside their units.
  const beds = out.beds.filter(b =>
    ms.some(m => {
      if (!m.nodeId) return true;
      return !!s && covers(s, m.nodeId, b.nodeId);
    }),
  );
  // Include holds from the live agent for accuracy (verified hospitals only).
  const summary =
    org.status === "verified"
      ? (hospital(orgId).receive.provider.summary() as { beds?: { id: string; held?: boolean; free?: boolean }[] })
      : { beds: [] };
  const held = new Map((summary.beds ?? []).map(b => [b.id, b]));
  return {
    ...out,
    beds: beds.map(b => ({ ...b, held: held.get(String(b.id))?.held ?? b.held, free: held.get(String(b.id))?.free ?? b.free })),
  };
});
