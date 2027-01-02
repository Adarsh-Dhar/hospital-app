import { member } from "@/lib/auth";
import { route, list } from "@/lib/http";
import { updateNode } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;
type P = { orgId: string; nodeId: string };

export const PATCH = route<P>(async (req, { orgId, nodeId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, nodeId });
  if (body.parentId !== undefined)
    await member(req, orgId, [...EDITORS], { write: true, wide: body.parentId === null, nodeId: body.parentId ? String(body.parentId) : undefined });
  if (body.serviceCodes !== undefined) await checkKnownCodes(orgId, { services: list(body.serviceCodes) });
  const store = storeFor(orgId);
  const data = await store.load();
  const node = updateNode(data, nodeId, {
    name: body.name !== undefined ? String(body.name) : undefined,
    parentId: body.parentId !== undefined ? (body.parentId === null ? null : String(body.parentId)) : undefined,
    order: Number.isInteger(body.order) ? Number(body.order) : undefined,
    active: body.active !== undefined ? body.active === true : undefined,
    serviceCodes: body.serviceCodes !== undefined ? list(body.serviceCodes) : undefined,
    code: body.code !== undefined ? String(body.code) : undefined,
    displayLabel: body.displayLabel !== undefined ? String(body.displayLabel) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, node };
});

// DELETE deactivates rather than deletes: beds and transfers may still point
// at the node, and ids must remain stable across versions.
export const DELETE = route<P>(async (req, { orgId, nodeId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, nodeId });
  const store = storeFor(orgId);
  const data = await store.load();
  updateNode(data, nodeId, { active: false, revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined });
  await store.save(data);
  return { ok: true };
});
