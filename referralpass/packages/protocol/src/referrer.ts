// Referring-hospital workflow: request -> needs_info -> sent -> accepted ->
// en_route -> handed_over (or rejected anywhere before acceptance). Moved out
// of northstar/src/lib/core.ts so every onboarded hospital can send referrals.
import crypto from "node:crypto";
import type { AgentContext, Json, SignedMessage } from "./index";

export const REQUEST_FIELDS = [
  "patientRef",
  "approvedBy",
  "service",
  "bed",
  "urgency",
  "consentRef",
  "report",
  "requires",
  "window",
] as const;

export interface ReceiverInfo {
  name: string;
  url: string;
  services: string[];
  bedCategories?: string[];
  // Manifest schema version: 2+ receivers understand `requires` and publish
  // per-service capability codes. Absent/older receivers must never receive
  // a requires list they would silently ignore.
  schemaVersion?: number;
  serviceCapabilities?: Record<string, string[]>;
}

export interface ReferrerTransfer extends Json {
  id: string;
  receiver?: string;
  direction?: "out";
  status: string;
  // Structure node the patient is leaving from, recorded for unit scoping.
  fromNodeId?: string;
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
  requires?: string[];
  window?: { startAt: number; endAt: number };
  unit?: string;
  ackedAt?: number;
  proof?: unknown;
  requestedAt?: number;
  cancelPending?: boolean;
  cancelReason?: string;
}

export interface ReferrerOptions {
  // Verified hospitals this hospital may refer to (partner manifests).
  receivers: () => Promise<ReceiverInfo[]>;
}

const pick = (p: Json) =>
  Object.fromEntries(REQUEST_FIELDS.map(k => [k, p[k]]));

// Optional reserved window for session resources: a sane forward interval
// no longer than a week, or nothing.
const normalizeWindow = (w: unknown): { startAt: number; endAt: number } | undefined => {
  const o = w as { startAt?: unknown; endAt?: unknown } | undefined;
  const startAt = Number(o?.startAt);
  const endAt = Number(o?.endAt);
  if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt || endAt - startAt > 7 * 864e5) {
    return undefined;
  }
  return { startAt, endAt };
};

class PeerUnavailableError extends Error {
  constructor(peer: string, cause: unknown) {
    super(`receiver unavailable: ${peer}`);
    this.name = "PeerUnavailableError";
    this.cause = cause;
  }
}

const responded = (e: unknown) => typeof (e as { status?: unknown })?.status === "number";
const CANCEL_FINAL = ["arrived", "handed_over", "rejected", "cancelled"];

export function createReferrer(agent: AgentContext, opts: ReferrerOptions) {
  const transfers = () =>
    (Object.values(agent.state.transfers) as ReferrerTransfer[]).filter(t => t.direction === "out");

  async function ask(type: string, body: Json): Promise<ReferrerTransfer> {
    const peer = String(
      (agent.state.transfers[body.id as string] as ReferrerTransfer | undefined)?.receiver ?? "",
    );
    if (!peer) throw new Error("unknown receiver");
    const m = agent.sign(peer, type, body);
    let r: SignedMessage;
    try {
      r = await agent.getJSON<SignedMessage>(`${peer}/a2a`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(m),
        timeoutMs: 30000,
      });
    } catch (e) {
      if (responded(e)) throw e;
      throw new PeerUnavailableError(peer, e);
    }
    const reply = await agent.verify(r, peer);
    if (reply.re !== m.nonce || reply.body.id !== body.id) throw new Error("reply does not match request");
    const t = agent.state.transfers[body.id as string] as ReferrerTransfer | undefined;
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
      unit: reply.body.unit,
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
    if (CANCEL_FINAL.includes(t.status)) {
      delete t.cancelPending;
      delete t.cancelReason;
    }
    agent.save();
    return t;
  }

  function getTransfer(id: string): ReferrerTransfer {
    const t = agent.state.transfers[id] as ReferrerTransfer | undefined;
    if (!t || t.direction !== "out") throw new Error("unknown transfer");
    return t;
  }

  // Fields safe to return to the staff UI.
  function viewTransfer(t: ReferrerTransfer): Json {
    return {
      id: t.id,
      receiver: t.receiver,
      status: t.status,
      patientRef: t.patientRef,
      approvedBy: t.approvedBy,
      service: t.service,
      bed: t.bed,
      urgency: t.urgency,
      fromNodeId: t.fromNodeId,
      missing: t.missing,
      reason: t.reason,
      warning: t.warning,
      receipt: t.receipt,
      unit: t.unit,
      requires: t.requires,
      window: t.window,
      requestedAt: t.requestedAt,
    };
  }

  async function requestTransfer(p: Json): Promise<ReferrerTransfer> {
    for (const k of ["patientRef", "approvedBy", "service", "bed", "urgency"] as const) {
      if (!String(p[k] ?? "").trim()) throw new Error(`${k} is required`);
    }
    if (!String(p.patientRef).startsWith("SIM-")) {
      throw new Error("demo accepts synthetic SIM- references only");
    }
    const known = await opts.receivers();
    const target = known.find(r => r.url === String(p.receiver ?? ""));
    if (!target) throw new Error("unknown or unapproved receiving hospital");
    if (target.services.length && !target.services.includes(String(p.service))) {
      throw new Error("receiver does not support this service");
    }
    if (target.bedCategories?.length && !target.bedCategories.includes(String(p.bed))) {
      throw new Error("receiver does not support this bed category");
    }
    const requires = Array.isArray(p.requires) ? p.requires.map(String).filter(Boolean) : [];
    if (requires.length) {
      if (!target.schemaVersion || target.schemaVersion < 2) {
        throw new Error("receiver cannot check capability requirements automatically");
      }
      const caps = target.serviceCapabilities?.[String(p.service)] ?? [];
      const unknown = requires.filter(c => !caps.includes(c));
      if (unknown.length) {
        throw new Error(`receiver does not advertise required capabilities: ${unknown.join(", ")}`);
      }
    }
    const id = `TR-${crypto.randomUUID().slice(0, 8)}`;
    const t = {
      ...pick(p),
      requires: requires.length ? requires : undefined,
      window: normalizeWindow(p.window),
      id,
      receiver: target.url,
      direction: "out",
      status: "sending",
      missing: [],
      requestedAt: Date.now(),
      fromNodeId: p.fromNodeId ? String(p.fromNodeId) : undefined,
    } as ReferrerTransfer;
    agent.state.transfers[id] = t;
    agent.log("request.approved", { id, by: p.approvedBy });
    agent.log(target.services.length ? "discovery.ok" : "discovery.offline", {
      id,
      receiver: target.name,
      services: target.services,
    });
    agent.save();
    try {
      return await ask("transfer.request", { ...pick(p), id, window: normalizeWindow(p.window) });
    } catch {
      return t;
    }
  }

  function sendEta(id: string, etaMinutes: number) {
    getTransfer(id);
    return ask("transfer.eta", { id, etaMinutes });
  }

  function sendInfo(id: string, consentRef: string, report: string) {
    getTransfer(id);
    return ask("transfer.info", { id, consentRef, report });
  }

  // Withdraw a referral. The receiver marks it cancelled and releases any bed
  // it was holding; once the patient has arrived it is too late to cancel.
  // Only a transport failure queues a local cancellation for retryPending;
  // an HTTP refusal means the receiver was reached and its state wins.
  async function cancelTransfer(id: string, reason?: string) {
    const t = getTransfer(id);
    try {
      return await ask("transfer.cancel", { id, reason });
    } catch (e) {
      if (!(e instanceof PeerUnavailableError)) {
        try {
          await ask("transfer.status", { id });
        } catch {
          /* keep the original refusal */
        }
        throw e;
      }
      t.status = "cancelled";
      t.reason = reason || "cancelled by referrer";
      t.cancelPending = true;
      t.cancelReason = t.reason;
      agent.log("transfer.cancelled", { id, offline: true });
      agent.save();
      return t;
    }
  }

  async function depart(id: string, etaMinutes: number) {
    getTransfer(id);
    const t = await ask("transfer.status", { id });
    if (t.status !== "accepted") throw new Error(`no active acceptance: ${t.status}`);
    return ask("transfer.depart", { id, etaMinutes });
  }

  // Ids of outgoing transfers that still need a retry push. Read under the
  // agent-state lock; each id is then retried via retryOne() in its own
  // locked section so one slow peer cannot hold the hospital's lock for the
  // whole sweep.
  function pendingRetryIds(): string[] {
    return transfers()
      .filter(t => !["rejected", "handed_over", "cancelled"].includes(t.status))
      .map(t => t.id);
  }

  // Push pending updates for one transfer until the receiver decides; safe
  // to run on an interval. The caller holds the agent-state lock, so the
  // peer round-trip inside ask() is bounded by one transfer's timeout.
  async function retryOne(id: string) {
    const t = transfers().find(x => x.id === id);
    if (!t) return;
    if (t.cancelPending) {
      try {
        await ask("transfer.cancel", { id: t.id, reason: t.cancelReason });
      } catch (e) {
        if (!(e instanceof PeerUnavailableError)) {
          try {
            await ask("transfer.status", { id: t.id });
          } catch {
            /* keep the pending cancellation */
          }
        }
      }
      return;
    }
    try {
      if (t.status === "sending") await ask("transfer.request", { ...pick(t), id: t.id });
      else await ask("transfer.status", { id: t.id });
    } catch {
      /* receiver may be offline; try again next tick */
    }
  }

  // Push pending updates until the receiver decides; safe to run on an interval.
  async function retryPending() {
    for (const id of pendingRetryIds()) await retryOne(id);
  }

  function outgoingView() {
    return { transfers: transfers().map(viewTransfer) };
  }

  return { ask, getTransfer, requestTransfer, sendEta, sendInfo, depart, cancelTransfer, retryPending, retryOne, pendingRetryIds, outgoingView };
}
