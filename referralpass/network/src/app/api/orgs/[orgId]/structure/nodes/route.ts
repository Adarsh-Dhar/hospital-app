import { member } from "@/lib/auth";
import { route, list } from "@/lib/http";
import { addNode, NODE_TYPES } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";
import type { NodeType } from "@/lib/structure-types";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const type = String(body.type ?? "") as NodeType;
  // Scope the edit to the parent node for unit-scoped structure managers.
  await member(req, orgId, [...EDITORS], { write: true, wide: !body.parentId, nodeId: body.parentId ? String(body.parentId) : undefined });
  await checkKnownCodes(orgId, { services: list(body.serviceCodes) });
  const store = storeFor(orgId);
  const data = await store.load();
  const node = addNode(data, {
    parentId: body.parentId === null || body.parentId === undefined ? null : String(body.parentId),
    type: NODE_TYPES.includes(type) ? type : ("" as NodeType),
    name: String(body.name ?? ""),
    code: body.code ? String(body.code) : undefined,
    displayLabel: body.displayLabel !== undefined ? String(body.displayLabel) : undefined,
    serviceCodes: list(body.serviceCodes),
    order: Number.isInteger(body.order) ? Number(body.order) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, node };
});
