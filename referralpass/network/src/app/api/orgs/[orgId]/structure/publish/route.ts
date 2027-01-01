import { hospital } from "@/lib/agents";
import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { primeBedStatus } from "@/lib/beds";
import { publish } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { saveOrg, getOrg } from "@/lib/store";

const PUBLISHERS = ["owner", "admin"] as const;

// Publish snapshots the draft as an immutable version, refreshes bed status
// for any new beds, and derives org.services for the public directory.
export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const { email } = await member(req, orgId, [...PUBLISHERS], { write: true, wide: true });
  const store = storeFor(orgId);
  const data = await store.load();
  const h = (await getOrg(orgId)).status === "verified" ? await hospital(orgId) : null;
  const held = new Set(
    ((h ? await h.receive.receiverView() : { transfers: [] }) as { transfers: { destination?: { bedId?: string }; status: string }[] })
      .transfers.filter(t => ["accepted", "en_route"].includes(t.status) && t.destination?.bedId)
      .map(t => String(t.destination!.bedId)),
  );
  const { version, services } = publish(data, held, email, {
    revision: Number.isInteger(body.revision) ? Number(body.revision) : undefined,
  });
  await store.save(data);
  await primeBedStatus(orgId, email);
  const org = await getOrg(orgId);
  org.services = services;
  await saveOrg(org);
  return { ok: true, version, services };
});
