import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { updateResource } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;
type P = { orgId: string; resourceId: string };

export const PATCH = route<P>(async (req, { orgId, resourceId }, body) => {
  const store0 = storeFor(orgId);
  const draft0 = (await store0.load()).draft;
  const current = (draft0?.resources ?? []).find(r => r.id === resourceId);
  await member(req, orgId, [...EDITORS], { write: true, nodeId: current?.nodeId });
  if (body.nodeId) await member(req, orgId, [...EDITORS], { write: true, nodeId: String(body.nodeId) });
  await checkKnownCodes(orgId, {
    resourceTypes: [body.type, body.kind].filter((x): x is string => typeof x === "string" && !!x.trim()),
    capabilities: body.capabilities !== undefined && Array.isArray(body.capabilities) ? body.capabilities.map(String) : undefined,
  });
  const store = storeFor(orgId);
  const data = await store.load();
  const resource = updateResource(data, resourceId, {
    nodeId: body.nodeId !== undefined ? String(body.nodeId) : undefined,
    kind: body.kind !== undefined ? String(body.kind) : undefined,
    label: body.label !== undefined ? String(body.label) : undefined,
    capacity: Number.isInteger(body.capacity) ? Number(body.capacity) : undefined,
    mode: body.mode !== undefined ? String(body.mode) : undefined,
    type: body.type !== undefined ? String(body.type) : undefined,
    capabilities: body.capabilities !== undefined ? (Array.isArray(body.capabilities) ? body.capabilities.map(String) : []) : undefined,
    quantity: Number.isInteger(body.quantity) ? Number(body.quantity) : undefined,
    hours: body.hours,
    prepBufferMin: body.prepBufferMin,
    cleanBufferMin: body.cleanBufferMin,
    turnoverBufferMin: body.turnoverBufferMin,
    closedDays: body.closedDays,
    active: body.active !== undefined ? body.active === true : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, resource };
});

// DELETE deactivates rather than deletes, matching nodes and beds.
export const DELETE = route<P>(async (req, { orgId, resourceId }, body) => {
  const draft = (await storeFor(orgId).load()).draft;
  const current = (draft?.resources ?? []).find(r => r.id === resourceId);
  await member(req, orgId, [...EDITORS], { write: true, nodeId: current?.nodeId });
  const store = storeFor(orgId);
  const data = await store.load();
  updateResource(data, resourceId, { active: false, revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined });
  await store.save(data);
  return { ok: true };
});
