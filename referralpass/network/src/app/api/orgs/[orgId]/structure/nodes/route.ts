import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { addNode, NODE_TYPES } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import type { NodeType } from "@/lib/structure-types";
import { list } from "@/lib/http";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

export const POST = route<{ orgId: string }>((req, { orgId }, body) => {
  const type = String(body.type ?? "") as NodeType;
  // Scope the edit to the parent node for unit-scoped structure managers.
  member(req, orgId, [...EDITORS], { write: true, wide: !body.parentId, nodeId: body.parentId ? String(body.parentId) : undefined });
  const store = storeFor(orgId);
  const data = store.load();
  const node = addNode(data, {
    parentId: body.parentId === null || body.parentId === undefined ? null : String(body.parentId),
    type: NODE_TYPES.includes(type) ? type : ("" as NodeType),
    name: String(body.name ?? ""),
    code: body.code ? String(body.code) : undefined,
    serviceCodes: list(body.serviceCodes),
    order: Number.isInteger(body.order) ? Number(body.order) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  store.save(data);
  return { ok: true, node };
});
