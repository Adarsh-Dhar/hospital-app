import { hospital } from "@/lib/agents";
import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { primeBedStatus } from "@/lib/beds";
import { publish, hospitalServices } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { codeResolver, heldBedIds } from "@/lib/v2db";
import { saveOrg, getOrg } from "@/lib/store";

const PUBLISHERS = ["owner", "admin"] as const;

// Publish snapshots the draft as an immutable version, refreshes bed status
// for any new beds, and derives org.services for the public directory.
export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const { email } = await member(req, orgId, [...PUBLISHERS], { write: true, wide: true });
  const store = storeFor(orgId);
  const data = await store.load();
  const h = (await getOrg(orgId)).status === "verified" ? await hospital(orgId) : null;
  const held = new Set([
    ...((h ? await h.receive.receiverView() : { transfers: [] }) as { transfers: { destination?: { bedId?: string }; status: string }[] })
      .transfers.filter(t => ["accepted", "en_route"].includes(t.status) && t.destination?.bedId)
      .map(t => String(t.destination!.bedId)),
    ...(await heldBedIds(orgId)),
  ]);
  const { version } = publish(data, held, email, {
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  await primeBedStatus(orgId, email);
  const org = await getOrg(orgId);
  // Partners only ever see shared codes: local catalogue entries resolve to
  // their core parent.
  const resolve = await codeResolver(orgId);
  const services = hospitalServices(data.versions[version], resolve);
  org.services = services;
  await saveOrg(org);
  return { ok: true, version, services };
});
