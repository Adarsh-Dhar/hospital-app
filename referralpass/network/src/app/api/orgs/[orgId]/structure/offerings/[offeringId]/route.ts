import { member } from "@/lib/auth";
import { route, list } from "@/lib/http";
import { removeOffering, updateOffering } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;
type P = { orgId: string; offeringId: string };

const scopeNode = async (orgId: string, offeringId: string) => {
  const draft = (await storeFor(orgId).load()).draft;
  return (draft?.offerings ?? []).find(o => o.id === offeringId)?.nodeId;
};

export const PATCH = route<P>(async (req, { orgId, offeringId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, nodeId: await scopeNode(orgId, offeringId) });
  if (body.nodeId) await member(req, orgId, [...EDITORS], { write: true, nodeId: String(body.nodeId) });
  await checkKnownCodes(orgId, {
    services: body.service !== undefined ? [String(body.service)] : undefined,
    resourceTypes: body.needsResources !== undefined ? list(body.needsResources) : undefined,
  });
  const store = storeFor(orgId);
  const data = await store.load();
  const offering = updateOffering(data, offeringId, {
    nodeId: body.nodeId !== undefined ? String(body.nodeId) : undefined,
    service: body.service !== undefined ? String(body.service) : undefined,
    hours: body.hours,
    needsTeam: body.needsTeam !== undefined ? (body.needsTeam === null ? null : String(body.needsTeam)) : undefined,
    needsResources: body.needsResources !== undefined ? list(body.needsResources) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, offering };
});

export const DELETE = route<P>(async (req, { orgId, offeringId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, nodeId: await scopeNode(orgId, offeringId) });
  const store = storeFor(orgId);
  const data = await store.load();
  removeOffering(data, offeringId, Number.isInteger(body.revision) ? Number(body.revision) : undefined);
  await store.save(data);
  return { ok: true };
});
