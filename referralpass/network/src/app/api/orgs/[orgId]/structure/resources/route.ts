import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { addResource } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, nodeId: String(body.nodeId ?? "") });
  await checkKnownCodes(orgId, {
    resourceTypes: [body.type, body.kind].filter((x): x is string => typeof x === "string" && !!x.trim()),
    capabilities: Array.isArray(body.capabilities) ? body.capabilities.map(String) : [],
  });
  const store = storeFor(orgId);
  const data = await store.load();
  const resource = addResource(data, {
    nodeId: text(String(body.nodeId ?? ""), "nodeId"),
    kind: String(body.kind ?? ""),
    label: String(body.label ?? ""),
    capacity: Number.isInteger(body.capacity) ? Number(body.capacity) : undefined,
    mode: body.mode !== undefined ? String(body.mode) : undefined,
    type: body.type !== undefined ? String(body.type) : undefined,
    capabilities: Array.isArray(body.capabilities) ? body.capabilities.map(String) : undefined,
    quantity: Number.isInteger(body.quantity) ? Number(body.quantity) : undefined,
    hours: body.hours,
    prepBufferMin: body.prepBufferMin,
    cleanBufferMin: body.cleanBufferMin,
    turnoverBufferMin: body.turnoverBufferMin,
    closedDays: body.closedDays,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, resource };
});
