import "./env";
import { createAgent, type AgentContext, type Json } from "@referralpass/protocol";

declare global {
  var __northstarAgent: AgentContext | undefined;
}

// One agent per server process; survives Next.js dev hot reloads.
export const agent: AgentContext =
  globalThis.__northstarAgent ??
  createAgent({
    dir: process.cwd(),
    name: "Northstar District General",
    port: 4001,
    manifest: {
      role: "referrer",
      protocol: "referralpass/0.1",
      requestFields: ["patientRef", "approvedBy", "service", "bed", "urgency", "consentRef", "report"],
      beds: ["icu", "general"],
      note: "Northstar refers patients to receiving hospitals such as Meridian.",
    },
  });

export const PEER = process.env.PEER_URL || process.env.MERIDIAN_PUBLIC_URL || "http://localhost:4002";

export interface Receiver {
  name: string;
  url: string;
  services: string[];
}

// Receivers = the configured peer(s) plus verified hospitals in the network
// directory. NETWORK_URL is the trust anchor; never take a URL from the browser.
export async function listReceivers(): Promise<Receiver[]> {
  const direct = await Promise.all(
    PEER.split(",").map(async url => {
      const m = await agent
        .getJSON<{ name?: string; services?: string[] }>(`${url}/.well-known/agent.json`)
        .catch(() => null);
      return { url, name: m?.name ?? url, services: m?.services ?? [] };
    }),
  );
  const network = process.env.NETWORK_URL
    ? await agent.getJSON<Receiver[]>(`${process.env.NETWORK_URL}/api/network`).catch(() => [])
    : [];
  return [...direct, ...network];
}

export interface Transfer extends Json {
  receiver?: string;
  id: string;
  status: string;
  patientRef?: string;
  approvedBy?: string;
  service?: string;
  bed?: string;
  urgency?: string;
  consentRef?: string;
  report?: string;
  missing?: string[];
  reason?: string;
  warning?: string;
  receipt?: Json;
  ackedAt?: number;
  proof?: unknown;
  requestedAt?: number;
}

export function pickTransfer(t: Transfer): Json {
  return Object.fromEntries(
    ["patientRef", "approvedBy", "service", "bed", "urgency", "consentRef", "report"].map(k => [k, t[k]]),
  );
}

export function getTransfer(id: string): Transfer {
  const t = agent.state.transfers[id] as Transfer | undefined;
  if (!t) throw new Error("unknown transfer");
  return t;
}
