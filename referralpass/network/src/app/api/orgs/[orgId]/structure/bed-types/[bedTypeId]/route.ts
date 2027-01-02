import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { removeBedType, updateBedType } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { checkKnownCodes } from "@/lib/v2db";

const EDITORS = ["owner", "admin", "structure_manager"] as const;
type P = { orgId: string; bedTypeId: string };

export const PATCH = route<P>(async (req, { orgId, bedTypeId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, wide: true });
  if (body.category !== undefined) await checkKnownCodes(orgId, { bedCategories: [String(body.category)] });
  const store = storeFor(orgId);
  const data = await store.load();
  const bedType = updateBedType(data, bedTypeId, {
    label: body.label !== undefined ? String(body.label) : undefined,
    category: body.category !== undefined ? String(body.category) : undefined,
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, bedType };
});

export const DELETE = route<P>(async (req, { orgId, bedTypeId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, wide: true });
  const store = storeFor(orgId);
  const data = await store.load();
  removeBedType(data, bedTypeId, Number.isInteger(body.revision) ? Number(body.revision) : undefined);
  await store.save(data);
  return { ok: true };
});
