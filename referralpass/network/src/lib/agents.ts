// One agent per hospital, generated from its registry record: own key, own
// state, own services and own partner allow-list.
import path from "node:path";
import { createAgent, type AgentContext } from "@referralpass/protocol";
import { createReceiver } from "@referralpass/protocol/receiver";
import { BEDS, DATA, getOrg, orgUrl } from "./store";

type Hospital = { agent: AgentContext } & ReturnType<typeof createReceiver>;

const g = globalThis as { __hospitals?: Map<string, Hospital> };
const cache = (g.__hospitals ??= new Map());

export function hospital(orgId: string): Hospital {
  const org = getOrg(orgId);
  if (org.status !== "verified") throw new Error("hospital is not verified");
  let h = cache.get(orgId);
  if (!h) {
    const agent = createAgent({
      dir: process.cwd(),
      name: org.name,
      port: 4003,
      env: { ...process.env, PUBLIC_URL: orgUrl(org.id), DATA_DIR: path.join(DATA, "orgs", org.id), PRIVATE_KEY_PEM: "" },
      init: { capacity: Object.fromEntries(BEDS.map(b => [b, {}])) },
      manifest: { role: "receiver", protocol: "referralpass/0.1" },
    });
    const receiver = createReceiver(agent, {
      beds: BEDS,
      services: () => getOrg(orgId).services,
      peers: () => getOrg(orgId).partners,
    });
    h = { agent, ...receiver };
    cache.set(orgId, h);
  }
  return h;
}
