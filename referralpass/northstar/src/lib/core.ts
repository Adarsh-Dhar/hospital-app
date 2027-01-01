// Northstar transfer workflow: request -> needs_info -> sent -> accepted ->
// en_route -> handed_over (or rejected anywhere before acceptance).
import { agent, PEER, type Transfer } from "./agent";
import type { Json, SignedMessage } from "@referralpass/protocol";

const RECEIVER = "http://localhost:4002/meridian_network";

export async function ask(type: string, body: Json): Promise<Transfer> {
  const m = agent.sign(PEER, type, body);
  const r = (await agent.getJSON<SignedMessage>(`${PEER}/a2a`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(m),
    timeoutMs: 10000,
  }));
  const reply = await agent.verify(r, PEER);
  if (reply.re !== m.nonce || reply.body.id !== body.id) throw new Error("reply does not match request");
  const t = agent.state.transfers[body.id as string] as Transfer | undefined;
  if (!t) throw new Error("unknown transfer");
  if (reply.body.status !== t.status) {
    t.status = String(reply.body.status);
    agent.log(`status.${t.status}`, { id: t.id, sig: reply.sig });
  }
  Object.assign(t, {
    missing: reply.body.missing,
    reason: reply.body.reason,
    receipt: reply.body.receipt,
    warning: reply.body.warning,
  });
  const receipt = t.receipt as { acceptedAt?: number } | undefined;
  if (["accepted", "en_route"].includes(t.status) && t.ackedAt !== receipt?.acceptedAt) {
    const prev = t.ackedAt;
    t.ackedAt = receipt?.acceptedAt;
    t.proof = reply;
    try {
      await ask("transfer.ack", { id: t.id });
      agent.log("acceptance.verified", { id: t.id });
    } catch (e) {
      t.ackedAt = prev;
      throw e;
    }
  }
  agent.save();
  return t;
}

const pick = (p: Json) =>
  Object.fromEntries(
    ["patientRef", "approvedBy", "service", "bed", "urgency", "consentRef", "report"].map(k => [k, p[k]]),
  );

export function getTransfer(id: string): Transfer {
  const t = agent.state.transfers[id] as Transfer | undefined;
  if (!t) throw new Error("unknown transfer");
  return t;
}

// Fields safe to return to the staff UI and site actions.
export function viewTransfer(t: Transfer): Json {
  return {
    id: t.id,
    status: t.status,
    missing: t.missing,
    reason: t.reason,
    warning: t.warning,
    receipt: t.receipt,
    requestedAt: t.requestedAt,
  };
}

export async function requestTransfer(p: Json): Promise<Transfer> {
  for (const k of ["patientRef", "approvedBy", "service", "bed", "urgency"]) {
    if (!String(p[k] ?? "").trim()) throw new Error(`${k} is required`);
  }
  if (!String(p.patientRef).startsWith("SIM-")) throw new Error("demo accepts synthetic SIM- references only");
  const man = await agent
    .getJSON<{ name?: string; services?: string[]; protocol?: string }>(`${PEER}/.well-known/agent.json`)
    .catch(() => null);
  if (man && (man.protocol !== "referralpass/0.1" || !(man.services ?? []).includes(String(p.service)))) {
    throw new Error("receiver does not support this protocol or service");
  }
  const id = `TR-${crypto.randomUUID().slice(0, 8)}`;
  const t = { ...pick(p), id, status: "sending", missing: [], requestedAt: Date.now() } as Transfer;
  agent.state.transfers[id] = t;
  agent.log("request.approved", { id, by: p.approvedBy });
  agent.log(man ? "discovery.ok" : "discovery.offline", {
    id,
    receiver: man?.name,
    services: man?.services,
    protocol: man?.protocol,
  });
  agent.save();
  try {
    return await ask("transfer.request", { ...pick(p), id });
  } catch {
    return t;
  }
}

export function sendEta(id: string, etaMinutes: number) {
  getTransfer(id);
  return ask("transfer.eta", { id, etaMinutes });
}

export function sendInfo(id: string, consentRef: string, report: string) {
  getTransfer(id);
  return ask("transfer.info", { id, consentRef, report });
}

export async function depart(id: string, etaMinutes: number) {
  getTransfer(id);
  const t = await ask("transfer.status", { id });
  if (t.status !== "accepted") throw new Error(`no active acceptance: ${t.status}`);
  return ask("transfer.depart", { id, etaMinutes });
}

// Interval replacement: push pending updates to Meridian until it decides.
export async function retryPending() {
  for (const t of Object.values(agent.state.transfers) as Transfer[]) {
    if (["rejected", "handed_over"].includes(t.status)) continue;
    try {
      if (t.status === "sending") await ask("transfer.request", { ...pick(t), id: t.id });
      else await ask("transfer.status", { id: t.id });
    } catch {
      /* Meridian may be offline; try again next tick */
    }
  }
}

// Retry worker: runs inside the route-handler process (imported by every API
// route), so it shares this process's agent state. Replaces the old setInterval.
const g = globalThis as { __northstarWorker?: boolean };
if (!g.__northstarWorker) {
  g.__northstarWorker = true;
  const ms = Number(process.env.POLL_MS || 3000);
  setInterval(() => {
    retryPending().catch(e => console.log("[worker] retry failed:", (e as Error).message));
  }, ms).unref();
}

export { RECEIVER };
