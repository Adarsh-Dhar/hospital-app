// One agent per hospital, generated from its registry record: own key, own
// state, own published structure and own partner allow-list. Each hospital
// both receives referrals (bed-level capacity from its structure) and sends
// them (the shared referrer workflow).
import path from "node:path";
import { createAgent, type AgentContext } from "@referralpass/protocol";
import { createReceiver } from "@referralpass/protocol/receiver";
import { createReferrer, type ReceiverInfo } from "@referralpass/protocol/referrer";
import { PROTOCOL_SCHEMA_VERSION } from "@referralpass/protocol/vocab";
import { bedCapacity } from "./beds";
import { bedCategories as catsOf, hospitalServices, nodePath, servicesAt } from "./structure";
import { storeFor, published } from "./structure-store";
import { codeResolver } from "./v2db";
import { DATA, getOrg, orgUrl } from "./store";
import { dbEnabled } from "./db";
import { loadAgentState, persistAgentState, recordInboxMessage } from "./transferdb";
import { putAgentKey } from "./v2db";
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
        signal: AbortSignal.timeout(15000),
      })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null);
      return {
        name: String(m?.name ?? url),
        url,
        services: Array.isArray(m?.services) ? m.services.map(String) : [],
        bedCategories: Array.isArray(m?.bedCategories) ? m.bedCategories.map(String) : [],
        schemaVersion: Number(m?.schemaVersion) || undefined,
        serviceCapabilities:
          m?.serviceCapabilities && typeof m.serviceCapabilities === "object"
            ? (m.serviceCapabilities as Record<string, unknown>)
            : undefined,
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
    // With Postgres configured the transfer ledger/audit/nonces live there;
    // state.json remains the fallback for DATABASE_URL-less development.
    const persisted = dbEnabled() ? await loadAgentState(orgId) : null;
    const agent = createAgent({
      dir: process.cwd(),
      name: org.name,
      port: 4003,
      state: persisted ?? undefined,
      onSave: dbEnabled() ? (s) => { void persistAgentState(orgId, s); } : undefined,
      onMessage: dbEnabled()
        ? (m) => recordInboxMessage(orgId, m.nonce, String(m.body?.id ?? ""), m.type)
        : undefined,
      env: {
        ...process.env,
        PUBLIC_URL: orgUrl(org.id),
        DATA_DIR: path.join(DATA, "orgs", org.id),
        PRIVATE_KEY_PEM: "",
      },
      manifest: { role: "referrer+receiver", protocol: "referralpass/0.1", schemaVersion: PROTOCOL_SCHEMA_VERSION },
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
    // Record the signing identity reference (public half only; private key
    // material stays in key.pem / PRIVATE_KEY_PEM, never in the database).
    if (dbEnabled()) {
      void putAgentKey({ keyId: "ed25519-1", kind: "signing", publicKey: agent.publicKey }, orgId)
        .catch(e => console.error(`[agent-key] ${orgId}:`, (e as Error).message));
    }
  }
  return h;
}

// Per-service capability codes a partner may require: the union of bed
// capabilities across every bed that can serve the service. Local capability
// codes never leave the hospital.
export async function serviceCapabilities(orgId: string, s: import("./structure-types").Structure): Promise<Record<string, string[]>> {
  const resolve = await codeResolver(orgId);
  const out: Record<string, Set<string>> = {};
  for (const svc of hospitalServices(s, resolve)) {
    const caps = new Set<string>();
    for (const bed of s.beds) {
      if (!bed.active) continue;
      const path = nodePath(s, bed.nodeId);
      if (!path.length || !path.every(n => n.active)) continue;
      if (!servicesAt(s, bed.nodeId).map(resolve).includes(svc)) continue;
      for (const c of bed.capabilities ?? []) if (!c.startsWith("local:")) caps.add(c);
    }
    out[svc] = caps;
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]));
}

// Fresh capability data for the public manifest/directory: derived from the
// latest published structure on every call, never cached.
export async function capabilities(orgId: string) {
  const s = await published(storeFor(orgId));
  const org = await getOrg(orgId);
  const resolve = s ? await codeResolver(orgId) : undefined;
  const services = s ? hospitalServices(s, resolve) : org.services;
  return {
    services,
    bedCategories: s ? catsOf(s, resolve) : [],
    serviceCapabilities: s ? await serviceCapabilities(orgId, s) : {},
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
  };
}
