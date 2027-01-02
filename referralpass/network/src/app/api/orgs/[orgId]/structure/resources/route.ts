import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { addResource } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, nodeId: String(body.nodeId ?? "") });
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
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, resource };
});
