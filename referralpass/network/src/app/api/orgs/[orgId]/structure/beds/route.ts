import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { addBeds } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

// POST adds one bed (codes: ["A-1"]) or a numbered range
// ({prefix:"ICU", from:1, to:10, pad:2} -> ICU-01..ICU-10).
export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const nodeId = text(body.nodeId, "nodeId");
  await member(req, orgId, [...EDITORS], { write: true, nodeId });
  await checkKnownCodes(orgId, { capabilities: Array.isArray(body.capabilities) ? body.capabilities.map(String) : [] });
  const store = storeFor(orgId);
  const data = await store.load();
  const beds = addBeds(data, {
    nodeId,
    bedTypeId: text(body.bedTypeId, "bedTypeId"),
    codes: Array.isArray(body.codes) ? body.codes.map(String) : undefined,
    prefix: body.prefix ? String(body.prefix) : undefined,
    from: Number.isInteger(body.from) ? Number(body.from) : undefined,
    to: Number.isInteger(body.to) ? Number(body.to) : undefined,
    pad: Number.isInteger(body.pad) ? Number(body.pad) : undefined,
    capabilities: Array.isArray(body.capabilities) ? body.capabilities.map(String) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, beds };
});
