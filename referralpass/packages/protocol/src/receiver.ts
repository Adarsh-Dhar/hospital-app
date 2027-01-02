// Receiving-hospital workflow, moved out of meridian/src/lib/core.ts so every
// onboarded hospital runs the same rules. Capacity comes from a provider:
// the default counts per bed type (Meridian), the network app supplies
// bed-level capacity from each hospital's published structure.
import type { AgentContext, Json, SignedMessage } from "./index";

export interface Transfer extends Json {
  id: string;
  from?: string;
  direction?: "in" | "out";
  patientRef?: string;
  approvedBy?: string;
  service?: string;
  bed?: string;
  urgency?: string;
  consentRef?: string;
  report?: string;
  // Capability codes the referrer requires the destination to satisfy
  // (protocol schema 2+). Unknown codes make the request not_possible.
  requires?: string[];
  // Optional reserved window for session-mode resources (theatre slot,
  // imaging appointment). Epoch milliseconds; endAt must exceed startAt.
  window?: { startAt: number; endAt: number };
  status: string;
  reason?: string;
  warning?: string;
  missing?: string[];
  receipt?: Json;
  destination?: Destination;
  unit?: string;
  eta?: number;
  etaAt?: number;
  receivedAt?: number;
}

export interface Destination {
  version: number;
  path: string[];
  nodeId: string;
  bedId: string;
  bedCode: string;
}

export type CapacityState = "verified" | "stale" | "unknown" | "unavailable";

export interface ReserveResult {
  ref: string;
  destination?: Destination;
}

export interface CapacityProvider {
  accepts(bed: string, service: string): Promise<boolean> | boolean;
  state(t: Transfer): Promise<CapacityState> | CapacityState;
  // `by` is the authenticated staff identity (session email) that triggered
  // the commit — never client- or model-supplied. Providers record it on the
  // reservation for audit.
  reserve(t: Transfer, choice?: string, by?: string): Promise<ReserveResult> | ReserveResult;
  arrive(t: Transfer, by?: string): Promise<void> | void;
  summary(): Promise<unknown> | unknown;
  // Advisory: units that could take this request, for staff scoping.
  matchUnits?(t: Transfer): Promise<string[]> | string[];
  // Human-readable reason when accepts() fails (shown to the referrer).
  explain?(t: Transfer): Promise<string> | string;
  // Release any commitments held for this transfer. Called when the transfer
  // leaves the holding states (cancel, revoke, arrive, handover). `by` is the
  // authenticated staff identity for staff-initiated releases; peer- and
  // system-initiated releases leave it undefined.
  release?(t: Transfer, event: string, by?: string): Promise<void> | void;
}

export interface Capacity {
  free?: number;
  at?: number;
  ref?: string;
}

export interface ReceiverOptions {
  // Legacy count-based mode (Meridian). Ignored when provider is given.
  beds?: string[];
  provider?: CapacityProvider;
  services: () => string[] | Promise<string[]>;
  peers: () => string[] | Promise<string[]>;
  validMs?: number;
  // Suspended hospitals stay readable: peers may poll transfer.status but
  // every state-changing message is refused.
  readOnly?: () => boolean | Promise<boolean>;
  // Re-verification keeps existing transfers updatable but refuses new
  // referral requests until verification completes.
  acceptingRequests?: () => boolean | Promise<boolean>;
}

export function createReceiver(agent: AgentContext, opts: ReceiverOptions) {
  const beds = opts.beds ?? [];
  const services = opts.services;
  const peers = opts.peers;
  const STALE = 15 * 60e3;
  const VALID = opts.validMs ?? 30 * 60e3;
  const capacityState = (bed: string): Capacity => (agent.state.capacity as Record<string, Capacity>)[bed] ?? {};

  const view = (t: Transfer): Transfer => ({
    ...t,
    warning:
      t.status === "en_route" && Number(t.etaAt) > Number((t.receipt as Json | undefined)?.validUntil)
        ? "acceptance expires before arrival: reconfirm"
        : undefined,
    status: t.status === "accepted" && Date.now() > Number((t.receipt as Json | undefined)?.validUntil) ? "expired" : t.status,
  });

  // Only incoming transfers belong to the receiving workflow; outgoing ones
  // (created when this hospital refers elsewhere) are handled by the referrer.
  const transfers = () =>
    (Object.values(agent.state.transfers) as Transfer[]).filter(t => t.direction !== "out");

  const holds = (bed: string, not?: string) =>
    transfers().filter(t => t.id !== not && t.bed === bed && ["accepted", "en_route"].includes(String(view(t).status))).length;

  function legacyCapacity(bed: string, not?: string): CapacityState {
    const c = capacityState(bed);
    if (!c.free && c.free !== 0) return "unknown";
    if (!c.at) return "unknown";
    if (Date.now() - Number(c.at) > STALE) return "stale";
    return Number(c.free) - holds(bed, not) > 0 ? "verified" : "unavailable";
  }

  // Count-based provider, the Meridian behaviour, used when no provider is given.
  const countProvider: CapacityProvider = {
    accepts: async (bed, service) => beds.includes(bed) && (await services()).includes(service),
    state: async t => legacyCapacity(String(t.bed)),
    reserve: async t => ({ ref: capacityState(String(t.bed)).ref ?? "" }),
    arrive: async t => {
      const c = capacityState(String(t.bed));
      c.free = Math.max(0, Number(c.free ?? 0) - 1);
      agent.save();
    },
    summary: async () => {
      const cap = agent.state.capacity as Record<string, { free?: number }>;
      return Object.fromEntries(
        beds.map(b => [b, { state: legacyCapacity(b), free: cap[b]?.free, held: holds(b) }]),
      );
    },
  };

  const provider = opts.provider ?? countProvider;
  const capState = async (t: Transfer, not?: string): Promise<CapacityState> =>
    opts.provider ? provider.state(t) : legacyCapacity(String(t.bed), not);

  const missing = (t: Transfer) => ["consentRef", "report"].filter(k => !String(t[k] ?? "").trim());

  // A requested resource window must be a sane forward interval no longer
  // than a week; anything else is dropped rather than trusted.
  function validWindow(w: unknown): { startAt: number; endAt: number } | undefined {
    const o = w as { startAt?: unknown; endAt?: unknown } | undefined;
    const startAt = Number(o?.startAt);
    const endAt = Number(o?.endAt);
    if (!Number.isFinite(startAt) || !Number.isFinite(endAt) || endAt <= startAt || endAt - startAt > 7 * 864e5) {
      return undefined;
    }
    return { startAt, endAt };
  }

  function getTransfer(id: string): Transfer {
    const t = agent.state.transfers[id] as Transfer | undefined;
    if (!t || t.direction === "out") throw new Error("unknown transfer");
    return t;
  }

  function need(v: unknown, msg: string): asserts v {
    if (!v) throw new Error(msg);
  }

  async function set(t: Transfer, status: string, detail: Json = {}): Promise<Transfer> {
    t.status = status;
    agent.log(`transfer.${status}`, { id: t.id, ...detail });
    if (status === "awaiting_clinician") agent.log("capacity.checked", { id: t.id, bed: t.bed, result: await capState(t) });
    agent.save();
    return view(t);
  }

  // ---------------------------------------------------------------------------
  // Signed /a2a endpoint: verify the peer's signature, replay-protect the nonce,
  // apply the message and answer with a signed transfer.state reply.

  async function handleA2A(msg: SignedMessage): Promise<SignedMessage> {
    await agent.verify(msg, await peers());
    for (const n in agent.state.seen) {
      if (Date.now() - Number(agent.state.seen[n]) > 120e3) delete agent.state.seen[n];
    }
    need(!agent.state.seen[msg.nonce], "replayed message");
    agent.state.seen[msg.nonce] = Date.now();
    agent.save();

    if ((await opts.readOnly?.()) && msg.type !== "transfer.status") {
      throw new Error("hospital is suspended");
    }

    const b = msg.body as Json;
    let t = agent.state.transfers[b.id as string] as Transfer | undefined;

    // A peer may only read or change the transfers it created.
    need(!t || (t.direction !== "out" && t.from === msg.from), "transfer belongs to another hospital");

    if (msg.type === "transfer.request" && !t && opts.acceptingRequests && !(await opts.acceptingRequests())) {
      throw new Error("hospital is pending verification");
    }

    if (msg.type === "transfer.request") {
      if (t) {
        need(t.direction !== "out" && t.patientRef === b.patientRef && t.service === b.service, "id reused for another request");
      } else {
        need(b.patientRef && b.approvedBy, "referrer approval missing");
        t = {
          id: String(b.id),
          from: msg.from,
          direction: "in",
          patientRef: b.patientRef,
          approvedBy: b.approvedBy,
          service: b.service,
          bed: b.bed,
          urgency: b.urgency,
          consentRef: b.consentRef,
          report: b.report,
          requires: Array.isArray(b.requires) ? b.requires.map(String) : undefined,
          window: validWindow(b.window),
          status: "",
          receivedAt: Date.now(),
          units: await provider.matchUnits?.({ id: String(b.id), service: String(b.service), bed: String(b.bed), requires: Array.isArray(b.requires) ? b.requires.map(String) : undefined, status: "" } as Transfer),
        } as unknown as Transfer;
        t.unit = (t.units as string[] | undefined)?.[0];
        agent.state.transfers[t.id] = t;
        if (!(await services()).includes(String(t.service))) {
          t.reason = "service not offered";
          await set(t, "rejected");
        } else if (!(await provider.accepts(String(b.bed), String(b.service)))) {
          t.reason = (await provider.explain?.(t)) ?? "no unit offers this service with that bed type";
          await set(t, "rejected");
        } else {
          await set(t, missing(t).length ? "needs_info" : "awaiting_clinician");
        }
      }
    } else if (msg.type === "transfer.info") {
      need(getTransfer(String(b.id)).status === "needs_info", "no information was requested");
      Object.assign(t!, { consentRef: b.consentRef, report: b.report });
      await set(t!, missing(t!).length ? "needs_info" : "awaiting_clinician");
    } else if (msg.type === "transfer.depart") {
      need(view(getTransfer(String(b.id))).status === "accepted", "no active acceptance");
      t!.eta = Number(b.etaMinutes);
      t!.etaAt = Date.now() + Number(t!.eta) * 60e3;
      await set(t!, "en_route", { eta: t!.eta });
    } else if (msg.type === "transfer.eta") {
      need(getTransfer(String(b.id)).status === "en_route", "not in transit");
      t!.etaAt = Date.now() + Number(b.etaMinutes) * 60e3;
      agent.log("transport.eta", { id: t!.id, minutes: b.etaMinutes });
      agent.save();
    } else if (msg.type === "transfer.cancel") {
      // The referrer withdraws the referral; any held bed is released because
      // holds only count accepted/en_route transfers.
      const cur = getTransfer(String(b.id));
      const s = String(view(cur).status);
      need(!["arrived", "handed_over", "rejected", "cancelled"].includes(s), `cannot cancel from ${s}`);
      cur.reason = String(b.reason ?? "").trim() || "cancelled by referrer";
      await set(cur, "cancelled", { reason: cur.reason });
      await provider.release?.(cur, "cancelled");
    } else if (msg.type === "transfer.ack") {
      need(t?.receipt, "nothing to acknowledge");
      agent.log("acceptance.acknowledged", { id: t!.id });
      agent.save();
    } else {
      need(msg.type === "transfer.status" && getTransfer(String(b.id)), "unknown message type");
    }

    const v = view(t!);
    return agent.sign(
      msg.from,
      "transfer.state",
      {
        id: v.id,
        status: v.status,
        missing: missing(v),
        reason: v.reason,
        receipt: v.receipt,
        warning: v.warning,
        unit: v.destination ? (v.destination.path ?? []).join(" / ") : v.unit,
      },
      msg.nonce,
    );
  }

  // Everything the staff UI polls: incoming transfers with derived status,
  // capacity summary and the tail of the audit chain.
  async function receiverView() {
    const state = agent.state;
    return {
      transfers: transfers().map(view),
      capacity: await provider.summary(),
      audit: state.audit.slice(-200),
      auditIntact: agent.intact(),
    };
  }

  // ---------------------------------------------------------------------------
  // Staff-facing operations (session-authenticated API routes).

  function setCapacity(bed: string, free: number): { ok: boolean } {
    const cap = (agent.state.capacity as Record<string, { free?: number; at?: number; ref?: string }>)[bed];
    need(cap && Number.isInteger(free) && free >= 0, "invalid capacity");
    cap.free = free;
    cap.at = Date.now();
    cap.ref = `CAP-${Date.now()}`;
    agent.log("capacity.verified", { bed, free });
    agent.save();
    return { ok: true };
  }

  async function decide(
    id: string,
    action: string,
    clinician: string,
    reason: string,
    specialistConfirmed: boolean,
    bedChoice?: string,
  ): Promise<Transfer> {
    const t = getTransfer(id);
    const s = String(view(t).status);
    need(clinician?.trim(), "clinician name required");

    if (action === "accept") {
      need(["awaiting_clinician", "expired", "revoked", "accepted", "en_route"].includes(s), `cannot accept from ${s}`);
      need(!missing(t).length, "information missing");
      need(specialistConfirmed, "specialist not confirmed");
      need((await capState(t)) === "verified", `capacity is ${await capState(t)}`);
      const res = await provider.reserve(t, bedChoice, clinician);
      t.destination = res.destination;
      t.receipt = {
        requestId: id,
        service: t.service,
        bed: t.bed,
        capacityRef: res.ref,
        authorisedBy: clinician,
        acceptedAt: Date.now(),
        validUntil: Date.now() + VALID,
        reservation: res.destination ? `bed ${res.destination.bedCode}` : "demo ledger hold",
        unit: res.destination ? res.destination.path.join(" / ") : undefined,
      };
      return set(t, s === "en_route" ? "en_route" : "accepted", { clinician });
    }

    need(reason?.trim() || !["reject", "revoke"].includes(action), "reason required");
    if (action === "reject") {
      need(["awaiting_clinician", "needs_info"].includes(s), `cannot reject from ${s}`);
      t.reason = reason;
      return set(t, "rejected", { clinician, reason });
    }
    if (action === "ask") {
      need(s === "awaiting_clinician", `cannot ask while ${s} — questions are only possible during clinician review`);
      need(reason?.trim(), "a question is required");
      t.reason = reason;
      return set(t, "needs_info", { clinician, question: reason });
    }
    if (action === "revoke") {
      need(["accepted", "en_route"].includes(s), "nothing to revoke");
      t.reason = reason;
      const out = await set(t, "revoked", { clinician, reason });
      await provider.release?.(t, "revoked", clinician);
      return out;
    }
    if (action === "arrive") {
      need(t.receipt && !["arrived", "handed_over"].includes(s), "cannot record arrival");
      const active = ["accepted", "en_route"].includes(s);
      if (!active && opts.provider) {
        // Acceptance lapsed: the clinician must choose a bed that is free now.
        need(bedChoice, "acceptance no longer active: choose a free bed");
        t.destination = (await provider.reserve(t, bedChoice, clinician)).destination;
      }
      if (active || opts.provider) await provider.arrive(t, clinician);
      const out = await set(t, "arrived", { clinician, acceptanceActive: active });
      await provider.release?.(t, "arrived", clinician);
      return out;
    }
    need(action === "handover" && s === "arrived", "record arrival first");
    const out = await set(t, "handed_over", { clinician });
    await provider.release?.(t, "handed_over", clinician);
    return out;
  }

  return { capacity: legacyCapacity, getTransfer, handleA2A, receiverView, setCapacity, decide, provider };
}
