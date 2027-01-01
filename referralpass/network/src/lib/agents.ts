// One agent per hospital, generated from its registry record: own key, own
// state, own published structure and own partner allow-list. Each hospital
// both receives referrals (bed-level capacity from its structure) and sends
// them (the shared referrer workflow).
import path from "node:path";
import { createAgent, type AgentContext } from "@referralpass/protocol";
import { createReceiver } from "@referralpass/protocol/receiver";
import { createReferrer, type ReceiverInfo } from "@referralpass/protocol/referrer";
import { bedCapacity } from "./beds";
import { bedCategories as catsOf, hospitalServices } from "./structure";
import { storeFor, published } from "./structure-store";
import { DATA, getOrg, orgUrl } from "./store";
import { ensureWorker } from "./worker";

type Hospital = {
  agent: AgentContext;
  receive: ReturnType<typeof createReceiver>;
  refer: ReturnType<typeof createReferrer>;
};

const g = globalThis as { __hospitals?: Map<string, Hospital> };
const cache = (g.__hospitals ??= new Map());

// Partner manifests are fetched live so service/bed changes propagate without
// a restart. partners[] only ever holds URLs from the verified directory.
export async function partnerReceivers(orgId: string): Promise<ReceiverInfo[]> {
  const org = await getOrg(orgId);
  return Promise.all(
    org.partners.map(async url => {
      const m = await fetch(`${url}/.well-known/agent.json`, {
        signal: AbortSignal.timeout(5000),
      })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
      return {
        name: String(m?.name ?? url),
        url,
        services: Array.isArray(m?.services) ? m.services.map(String) : [],
        bedCategories: Array.isArray(m?.bedCategories) ? m.bedCategories.map(String) : [],
      } as ReceiverInfo;
    }),
  );
}

export async function hospital(orgId: string, opts: { allowPending?: boolean } = {}): Promise<Hospital> {
  const org = await getOrg(orgId);
  // Suspended hospitals keep a live agent so staff can still view transfers;
  // the receiver refuses state-changing messages and member({write}) blocks
  // staff writes, which makes suspension read-only rather than invisible.
  // Re-verification keeps the agent live for existing transfers only; the
  // receiver refuses brand-new referral requests until verification completes.
  const live = org.status === "verified" || org.status === "suspended" || (opts.allowPending && org.status === "pending_verification");
  if (!live) {
    throw new Error("hospital is not verified");
  }
  ensureWorker();
  let h = cache.get(orgId);
  if (!h) {
    const agent = createAgent({
      dir: process.cwd(),
      name: org.name,
      port: 4003,
      env: {
        ...process.env,
        PUBLIC_URL: orgUrl(org.id),
        DATA_DIR: path.join(DATA, "orgs", org.id),
        PRIVATE_KEY_PEM: "",
      },
      manifest: { role: "referrer+receiver", protocol: "referralpass/0.1" },
    });
    const receive = createReceiver(agent, {
      provider: bedCapacity(agent, orgId),
      services: () => getOrg(orgId).then(o => o.services),
      peers: () => getOrg(orgId).then(o => o.partners),
      readOnly: () => getOrg(orgId).then(o => o.status === "suspended"),
      acceptingRequests: () => getOrg(orgId).then(o => o.status === "verified"),
    });
    const refer = createReferrer(agent, { receivers: () => partnerReceivers(orgId) });
    h = { agent, receive, refer };
    cache.set(orgId, h);
  }
  return h;
}

// Fresh capability data for the public manifest/directory: derived from the
// latest published structure on every call, never cached.
export async function capabilities(orgId: string) {
  const s = await published(storeFor(orgId));
  const org = await getOrg(orgId);
  return {
    services: s ? hospitalServices(s) : org.services,
    bedCategories: s ? catsOf(s) : [],
  };
}
