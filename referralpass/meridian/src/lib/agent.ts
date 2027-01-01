import "./env";
import { createAgent, type AgentContext, type Json } from "@referralpass/protocol";

declare global {
  var __meridianAgent: AgentContext | undefined;
}

export const SERVICES = ["neurosurgery", "cardiology", "trauma"];
export const BEDS = ["icu", "general"];

// One agent per server process; survives Next.js dev hot reloads.
export const agent: AgentContext =
  globalThis.__meridianAgent ??
  createAgent({
    dir: process.cwd(),
    name: "Meridian Regional Specialist",
    port: 4002,
    init: { capacity: { icu: {}, general: {} } },
    manifest: {
      role: "receiver",
      protocol: "referralpass/0.1",
      services: SERVICES,
    },
  });

export const PEER = process.env.PEER_URL || process.env.NORTHSTAR_PUBLIC_URL || "http://127.0.0.1:4001";

export interface MeridianTransfer extends Json {
  id: string;
  patientRef?: string;
  approvedBy?: string;
  service?: string;
  bed?: string;
  urgency?: string;
  consentRef?: string;
  report?: string;
  status: string;
  reason?: string;
  warning?: string;
  missing?: string[];
  receipt?: Json;
  eta?: number;
  etaAt?: number;
  receivedAt?: number;
}

export interface Capacity {
  free?: number;
  at?: number;
  ref?: string;
}

export function capacityState(bed: string): Capacity {
  return (agent.state.capacity as Record<string, Capacity>)[bed] ?? {};
}
