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
export const POST = route<{ orgId: string }>(async (req, { orgId }) => {
  const { email } = member(req, orgId, [...PUBLISHERS], { write: true, wide: true });
  const store = storeFor(orgId);
  const data = store.load();
  const held = new Set(
    ((getOrg(orgId).status === "verified" ? hospital(orgId).receive.receiverView().transfers : []) as { destination?: { bedId?: string }; status: string }[])
      .filter(t => ["accepted", "en_route"].includes(t.status) && t.destination?.bedId)
      .map(t => String(t.destination!.bedId)),
  );
  const { version, services } = publish(data, held, email);
  store.save(data);
  primeBedStatus(orgId, email);
  const org = getOrg(orgId);
  org.services = services;
  saveOrg(org);
  return { ok: true, version, services };
});
