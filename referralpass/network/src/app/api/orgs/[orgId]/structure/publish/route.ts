import { capabilities, hospital } from "@/lib/agents";
import { member } from "@/lib/auth";
import { route } from "@/lib/http";
import { primeBedStatus } from "@/lib/beds";
import { publish, hospitalServices } from "@/lib/structure";
import { storeFor } from "@/lib/structure-store";
import { codeResolver, heldBedIds, checkKnownCodes, putAgentConfig } from "@/lib/v2db";
import { saveOrg, getOrg } from "@/lib/store";

const PUBLISHERS = ["owner", "admin"] as const;

// Publish snapshots the draft as an immutable version, refreshes bed status
// for any new beds, and derives org.services for the public directory.
export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const { email } = await member(req, orgId, [...PUBLISHERS], { write: true, wide: true });
  const store = storeFor(orgId);
  const data = await store.load();
  // Local catalogue entries can be deleted after a draft references them;
  // publishing must not ship codes the hospital no longer recognises.
  const draft = data.draft;
  if (draft) {
    await checkKnownCodes(orgId, {
      services: [
        ...draft.nodes.flatMap(n => n.serviceCodes),
        ...(draft.offerings ?? []).map(o => o.service),
      ],
      bedCategories: draft.bedTypes.map(t => t.category),
      resourceTypes: [
        ...(draft.resources ?? []).flatMap(r => [r.type, r.kind]),
        ...(draft.offerings ?? []).flatMap(o => o.needsResources ?? []),
      ].filter((x): x is string => !!x),
      capabilities: [
        ...draft.beds.flatMap(b => b.capabilities ?? []),
        ...(draft.resources ?? []).flatMap(r => r.capabilities ?? []),
      ],
    });
  }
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
  // Snapshot what the agent now advertises into the versioned config history.
  await putAgentConfig(orgId, { publishedCapabilities: await capabilities(orgId) }, email);
  return { ok: true, version, services };
});
