import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { addBeds } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

// POST adds one bed (codes: ["A-1"]) or a numbered range
// ({prefix:"ICU", from:1, to:10, pad:2} -> ICU-01..ICU-10).
export const POST = route<{ orgId: string }>((req, { orgId }, body) => {
  const nodeId = text(body.nodeId, "nodeId");
  member(req, orgId, [...EDITORS], { write: true, nodeId });
  const store = storeFor(orgId);
  const data = store.load();
  const beds = addBeds(data, {
    nodeId,
    bedTypeId: text(body.bedTypeId, "bedTypeId"),
    codes: Array.isArray(body.codes) ? body.codes.map(String) : undefined,
    prefix: body.prefix ? String(body.prefix) : undefined,
    from: Number.isInteger(body.from) ? Number(body.from) : undefined,
    to: Number.isInteger(body.to) ? Number(body.to) : undefined,
    pad: Number.isInteger(body.pad) ? Number(body.pad) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  store.save(data);
  return { ok: true, beds };
});
