import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { updateBed } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;
type P = { orgId: string; bedId: string };

export const PATCH = route<P>(async (req, { orgId, bedId }, body) => {
  // Scope against the bed's current unit when moving is not requested.
  const store0 = storeFor(orgId);
  const draft0 = (await store0.load()).draft;
  const current = draft0?.beds.find(b => b.id === bedId);
  await member(req, orgId, [...EDITORS], {
    write: true,
    nodeId: current?.nodeId,
  });
  if (body.nodeId) await member(req, orgId, [...EDITORS], { write: true, nodeId: String(body.nodeId) });
  if (body.capabilities !== undefined) {
    await checkKnownCodes(orgId, { capabilities: Array.isArray(body.capabilities) ? body.capabilities.map(String) : [] });
  }
  const store = storeFor(orgId);
  const data = await store.load();
  const bed = updateBed(data, bedId, {
    nodeId: body.nodeId !== undefined ? String(body.nodeId) : undefined,
    bedTypeId: body.bedTypeId !== undefined ? String(body.bedTypeId) : undefined,
    code: body.code !== undefined ? String(body.code) : undefined,
    active: body.active !== undefined ? body.active === true : undefined,
    capabilities: body.capabilities !== undefined ? (Array.isArray(body.capabilities) ? body.capabilities.map(String) : []) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, bed };
});

export const DELETE = route<P>(async (req, { orgId, bedId }, body) => {
  const draft = (await storeFor(orgId).load()).draft;
  const current = draft?.beds.find(b => b.id === bedId);
  await member(req, orgId, [...EDITORS], { write: true, nodeId: current?.nodeId });
  const store = storeFor(orgId);
  const data = await store.load();
  updateBed(data, bedId, { active: false, revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined });
  await store.save(data);
  return { ok: true };
});
