import { member } from "@/lib/auth";
import { route, list } from "@/lib/http";
import { addOffering } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

// POST attaches a service offering to a node: service code plus hours,
// an on-call specialty and required resource types.
export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const nodeId = String(body.nodeId ?? "");
  await member(req, orgId, [...EDITORS], { write: true, nodeId });
  await checkKnownCodes(orgId, {
    services: [String(body.service ?? "")].filter(Boolean),
    resourceTypes: list(body.needsResources),
  });
  const store = storeFor(orgId);
  const data = await store.load();
  const offering = addOffering(data, {
    nodeId,
    service: String(body.service ?? ""),
    hours: body.hours,
    needsTeam: body.needsTeam !== undefined ? String(body.needsTeam) : undefined,
    needsResources: list(body.needsResources),
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, offering };
});
