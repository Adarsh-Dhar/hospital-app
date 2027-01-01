import "./env";
import { createAgent, type AgentContext } from "@referralpass/protocol";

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

// Comma-separated allow-list of referring hospitals.
export const PEERS = (process.env.PEER_URL || process.env.NORTHSTAR_PUBLIC_URL || "http://127.0.0.1:4001")
  .split(",")
  .map(u => u.trim())
  .filter(Boolean);
