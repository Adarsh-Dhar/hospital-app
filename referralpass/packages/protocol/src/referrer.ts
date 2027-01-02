// Referring-hospital workflow: request -> needs_info -> sent -> accepted ->
// en_route -> handed_over (or rejected anywhere before acceptance). Moved out
// of northstar/src/lib/core.ts so every onboarded hospital can send referrals.
import crypto from "node:crypto";
import { QUASI, type AgentContext, type Json, type SignedMessage } from "./index";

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
  // Runs fn as the only mutator of this hospital's agent state: the caller
  // (network app) reloads the latest persisted snapshot, runs fn, persists
  // every save and flushes before releasing. Outbound peer HTTP calls must
  // happen OUTSIDE this callback — holding one hospital's state lock across
  // a peer call deadlocks when two hospitals refer to each other at once
  // (each side waits for the other's lock while holding its own). When
  // omitted, fn runs directly.
  locked?: <T>(fn: () => T | Promise<T>) => Promise<T>;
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

// One outbound /a2a message. `peer` is the receiver URL captured under the
// state lock at prepare time so the unlocked send phase needs no state read.
interface Exchange {
  type: string;
  body: Json;
  peer: string;
}

interface Applied {
  transfer: ReferrerTransfer;
  // Follow-up exchange to send next (transfer.ack after an acceptance).
  next?: Exchange;
  // Undoes the optimistic ack marker when the follow-up fails; persisted.
  revertAckedAt?: () => void;
}

export function createReferrer(agent: AgentContext, opts: ReferrerOptions) {
  const locked: <T>(fn: () => T | Promise<T>) => Promise<T> = opts.locked ?? (async fn => fn());

  const transfers = () =>
    (Object.values(agent.state.transfers) as ReferrerTransfer[]).filter(t => t.direction === "out");

  // Audit entry for an outbound message, recorded under the state lock at
  // prepare time (or when a follow-up is emitted) so sends that never get a
  // reply are still in the chain — same coverage sign() gave before.
  const logSent = (ex: Exchange) => {
    if (!QUASI.has(ex.type)) agent.log("message.sent", { id: ex.body.id, type: ex.type, body: ex.body });
  };

  // Step 1 of the outbox cycle, under the state lock: validate the transfer,
  // build the exchange and log the send. Returns null when there is nothing
  // to send (unknown/already-final transfer in retry paths).
  function prepare(make: () => Exchange | null): Promise<Exchange | null> {
    return locked(() => {
      const ex = make();
      if (!ex) return null;
      if (!ex.peer) throw new Error("unknown receiver");
      logSent(ex);
      return ex;
    });
  }

  // Exchange for an existing outgoing transfer (eta/info/depart/cancel/status).
  const prepareFor = (id: string, type: string, body: Json) =>
    prepare(() => {
      const t = getTransfer(id);
      return { type, body: { ...body, id }, peer: String(t.receiver ?? "") };
    });

  // Step 2: sign, POST and verify the reply. Quiet sign/verify: nothing here
  // may touch agent.state — this runs while another mutation may hold the
  // lock. The audit entries are written by prepare() and applyReply() instead.
  async function send(ex: Exchange): Promise<{ m: SignedMessage; reply: SignedMessage }> {
    const m = agent.sign(ex.peer, ex.type, ex.body, "", { quiet: true });
    let r: SignedMessage;
    try {
      r = await agent.getJSON<SignedMessage>(`${ex.peer}/a2a`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(m),
        timeoutMs: 30000,
      });
    } catch (e) {
      if (responded(e)) throw e;
      throw new PeerUnavailableError(ex.peer, e);
    }
    return { m, reply: await agent.verify(r, ex.peer, { quiet: true }) };
  }

  // Step 3, under the state lock: apply the verified reply to the transfer.
  // Mirrors the old ask() bookkeeping — status/missing/reason/receipt/warning/
  // unit, the optimistic ack marker, and cancelPending cleanup.
  function applyReply(ex: Exchange, m: SignedMessage, reply: SignedMessage): Applied {
    if (reply.re !== m.nonce || reply.body.id !== ex.body.id) throw new Error("reply does not match request");
    const t = agent.state.transfers[ex.body.id as string] as ReferrerTransfer | undefined;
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
    let next: Exchange | undefined;
    let revertAckedAt: (() => void) | undefined;
    const receipt = t.receipt as { acceptedAt?: number } | undefined;
    if (["accepted", "en_route"].includes(t.status) && t.ackedAt !== receipt?.acceptedAt) {
      const prev = t.ackedAt;
      t.ackedAt = receipt?.acceptedAt;
      t.proof = reply;
      next = { type: "transfer.ack", body: { id: t.id }, peer: ex.peer };
      logSent(next);
      const tid = t.id;
      revertAckedAt = () => {
        // Re-fetch: a state reload between apply and revert detaches `t`.
        const cur = agent.state.transfers[tid] as ReferrerTransfer | undefined;
        if (cur) cur.ackedAt = prev;
        agent.save();
      };
    }
    if (CANCEL_FINAL.includes(t.status)) {
      delete t.cancelPending;
      delete t.cancelReason;
    }
    if (ex.type === "transfer.ack") agent.log("acceptance.verified", { id: t.id });
    agent.save();
    return { transfer: t, next, revertAckedAt };
  }

  // Drive one exchange through the outbox cycle, following transfer.ack
  // follow-ups. Any send/apply failure is handed to onError under the lock
  // contract of the caller; a failed follow-up first reverts the optimistic
  // ack marker, exactly like the old nested ask() did.
  async function pump(
    first: Exchange,
    onError: (ex: Exchange, e: unknown) => Promise<ReferrerTransfer>,
  ): Promise<ReferrerTransfer> {
    let ex: Exchange = first;
    let revert: (() => void) | undefined;
    for (;;) {
      let applied: Applied;
      try {
        const res = await send(ex);
        applied = await locked(() => applyReply(ex, res.m, res.reply));
      } catch (e) {
        if (revert) await locked(revert).catch(() => {});
        revert = undefined;
        // The outcome handlers decide whether this is fatal; log it either
        // way so a stuck "sending" transfer is diagnosable after the fact.
        console.error(`[referrer] ${ex.type} ${String(ex.body.id)} failed:`, (e as Error)?.message ?? e);
        return onError(ex, e);
      }
      revert = applied.revertAckedAt;
      if (!applied.next) return applied.transfer;
      ex = applied.next;
    }
  }

  // Best-effort status refresh used after a refused cancel: push one status
  // request and apply the reply, ignoring every failure.
  async function refreshQuiet(id: string) {
    try {
      const t = agent.state.transfers[id] as ReferrerTransfer | undefined;
      const peer = String(t?.receiver ?? "");
      if (!t || !peer) return;
      let ex: Exchange | undefined = { type: "transfer.status", body: { id }, peer };
      while (ex) {
        const cur: Exchange = ex;
        const res = await send(cur);
        const applied: Applied = await locked(() => applyReply(cur, res.m, res.reply));
        ex = applied.next;
      }
    } catch {
      /* keep the original refusal */
    }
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
    // Manifest fetches are plain HTTP to /.well-known — no agent lock needed,
    // so they stay outside the locked prepare step.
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
    const window = normalizeWindow(p.window);
    // Prepare under the lock: the transfer is durable before any peer call,
    // so a crash mid-send leaves a "sending" record the retry worker replays.
    const ex = await prepare(() => {
      const t = {
        ...pick(p),
        requires: requires.length ? requires : undefined,
        window,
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
      return { type: "transfer.request", body: { ...pick(p), id, window }, peer: target.url };
    });
    // Any exchange failure leaves the durable "sending" record in place.
    return pump(ex!, async () => getTransfer(id));
  }

  async function sendEta(id: string, etaMinutes: number) {
    const ex = await prepareFor(id, "transfer.eta", { etaMinutes });
    return pump(ex!, e => Promise.reject(e));
  }

  function sendInfo(id: string, consentRef: string, report: string) {
    return prepareFor(id, "transfer.info", { consentRef, report }).then(ex =>
      pump(ex!, e => Promise.reject(e)),
    );
  }

  // Withdraw a referral. The receiver marks it cancelled and releases any bed
  // it was holding; once the patient has arrived it is too late to cancel.
  // Only a transport failure queues a local cancellation for retryPending;
  // an HTTP refusal means the receiver was reached and its state wins.
  async function cancelTransfer(id: string, reason?: string) {
    const ex = await prepareFor(id, "transfer.cancel", { reason });
    return pump(ex!, async (_failed, e) => {
      if (e instanceof PeerUnavailableError) {
        return locked(async () => {
          const t = getTransfer(id);
          t.status = "cancelled";
          t.reason = reason || "cancelled by referrer";
          t.cancelPending = true;
          t.cancelReason = t.reason;
          agent.log("transfer.cancelled", { id, offline: true });
          agent.save();
          return t;
        });
      }
      await refreshQuiet(id);
      throw e;
    });
  }

  async function depart(id: string, etaMinutes: number) {
    const t = await pump((await prepareFor(id, "transfer.status", {}))!, e => Promise.reject(e));
    if (t.status !== "accepted") throw new Error(`no active acceptance: ${t.status}`);
    const ex = await prepareFor(id, "transfer.depart", { etaMinutes });
    return pump(ex!, e => Promise.reject(e));
  }

  // Compatibility wrapper around the outbox cycle for a bare message type.
  async function ask(type: string, body: Json): Promise<ReferrerTransfer> {
    const ex = await prepare(() => {
      const t = agent.state.transfers[String(body.id ?? "")] as ReferrerTransfer | undefined;
      return { type, body, peer: String(t?.receiver ?? "") };
    });
    return pump(ex!, e => Promise.reject(e));
  }

  // Ids of outgoing transfers that still need a retry push. Read under the
  // agent-state lock; each id is then retried via retryOne() in its own
  // locked sections so one slow peer cannot hold the hospital's lock — and
  // its Postgres advisory lock — across a peer HTTP call.
  function pendingRetryIds(): string[] {
    return transfers()
      .filter(t => !["rejected", "handed_over", "cancelled"].includes(t.status))
      .map(t => t.id);
  }

  // Push pending updates for one transfer until the receiver decides; safe
  // to run on an interval. The exchange runs as prepare -> send -> apply, so
  // the peer round-trip never happens inside the agent-state lock.
  async function retryOne(id: string) {
    const ex = await prepare(() => {
      const t = transfers().find(x => x.id === id);
      if (!t) return null;
      const peer = String(t.receiver ?? "");
      if (!peer) return null;
      if (t.cancelPending) {
        return { type: "transfer.cancel", body: { id, reason: t.cancelReason }, peer };
      }
      if (t.status === "sending") {
        return { type: "transfer.request", body: { ...pick(t), id: t.id }, peer };
      }
      return { type: "transfer.status", body: { id }, peer };
    });
    if (!ex) return;
    const cancel = ex.type === "transfer.cancel";
    await pump(ex, async (_failed, e) => {
      // A refused cancellation is followed by a best-effort status refresh,
      // matching the old ask() fallback; transport failures just retry next tick.
      if (cancel && !(e instanceof PeerUnavailableError)) await refreshQuiet(id);
      return getTransfer(id);
    });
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
