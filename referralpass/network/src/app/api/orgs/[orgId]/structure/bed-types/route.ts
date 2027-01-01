import { member } from "@/lib/auth";
import { route, text } from "@/lib/http";
import { addBedType } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";

const EDITORS = ["owner", "admin", "structure_manager"] as const;

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  await member(req, orgId, [...EDITORS], { write: true, wide: true });
  const store = storeFor(orgId);
  const data = await store.load();
  const bedType = addBedType(data, {
    label: text(body.label, "label"),
    category: String(body.category ?? ""),
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  return { ok: true, bedType };
});
