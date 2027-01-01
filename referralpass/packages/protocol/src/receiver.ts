// Receiving-hospital workflow, moved out of meridian/src/lib/core.ts so every
// onboarded hospital runs the same rules with its own services, beds and peers.
import type { AgentContext, Json, SignedMessage } from "./index";

export interface Transfer extends Json {
  id: string;
  from?: string;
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

export interface ReceiverOptions {
  beds: string[];
  services: () => string[];
  peers: () => string[];
  validMs?: number;
}

export function createReceiver(agent: AgentContext, opts: ReceiverOptions) {
  const { beds, services, peers } = opts;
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

  const transfers = () => Object.values(agent.state.transfers) as Transfer[];

  const holds = (bed: string, not?: string) =>
    transfers().filter(t => t.id !== not && t.bed === bed && ["accepted", "en_route"].includes(String(view(t).status))).length;

  function capacity(bed: string, not?: string): string {
    const c = capacityState(bed);
    if (!c.free && c.free !== 0) return "unknown";
    if (!c.at) return "unknown";
    if (Date.now() - Number(c.at) > STALE) return "stale";
    return Number(c.free) - holds(bed, not) > 0 ? "verified" : "unavailable";
  }

  const missing = (t: Transfer) => ["consentRef", "report"].filter(k => !String(t[k] ?? "").trim());

  function getTransfer(id: string): Transfer {
    const t = agent.state.transfers[id] as Transfer | undefined;
    if (!t) throw new Error("unknown transfer");
    return t;
  }

  function need(v: unknown, msg: string): asserts v {
    if (!v) throw new Error(msg);
  }

  function set(t: Transfer, status: string, detail: Json = {}): Transfer {
    t.status = status;
    agent.log(`transfer.${status}`, { id: t.id, ...detail });
    if (status === "awaiting_clinician") agent.log("capacity.checked", { id: t.id, bed: t.bed, result: capacity(String(t.bed)) });
    agent.save();
    return view(t);
  }

  // ---------------------------------------------------------------------------
  // Signed /a2a endpoint: verify the peer's signature, replay-protect the nonce,
  // apply the message and answer with a signed transfer.state reply.

  async function handleA2A(msg: SignedMessage): Promise<SignedMessage> {
    await agent.verify(msg, peers());
    for (const n in agent.state.seen) {
      if (Date.now() - Number(agent.state.seen[n]) > 120e3) delete agent.state.seen[n];
    }
    need(!agent.state.seen[msg.nonce], "replayed message");
    agent.state.seen[msg.nonce] = Date.now();
    agent.save();

    const b = msg.body as Json;
    let t = agent.state.transfers[b.id as string] as Transfer | undefined;

    // A peer may only read or change the transfers it created.
    need(!t || t.from === msg.from, "transfer belongs to another hospital");

    if (msg.type === "transfer.request") {
      if (t) {
        need(t.patientRef === b.patientRef && t.service === b.service, "id reused for another request");
      } else {
        need(b.patientRef && b.approvedBy, "referrer approval missing");
        need(String(b.bed) in (agent.state.capacity as object), "unknown bed type");
        t = {
          id: String(b.id),
          from: msg.from,
          patientRef: b.patientRef,
          approvedBy: b.approvedBy,
          service: b.service,
          bed: b.bed,
          urgency: b.urgency,
          consentRef: b.consentRef,
          report: b.report,
          status: "",
          receivedAt: Date.now(),
        } as Transfer;
        agent.state.transfers[t.id] = t;
        if (!services().includes(String(t.service))) {
          t.reason = "service not offered";
          set(t, "rejected");
        } else {
          set(t, missing(t).length ? "needs_info" : "awaiting_clinician");
        }
      }
    } else if (msg.type === "transfer.info") {
      need(getTransfer(String(b.id)).status === "needs_info", "no information was requested");
      Object.assign(t!, { consentRef: b.consentRef, report: b.report });
      set(t!, missing(t!).length ? "needs_info" : "awaiting_clinician");
    } else if (msg.type === "transfer.depart") {
      need(view(getTransfer(String(b.id))).status === "accepted", "no active acceptance");
      t!.eta = Number(b.etaMinutes);
      t!.etaAt = Date.now() + Number(t!.eta) * 60e3;
      set(t!, "en_route", { eta: t!.eta });
    } else if (msg.type === "transfer.eta") {
      need(getTransfer(String(b.id)).status === "en_route", "not in transit");
      t!.etaAt = Date.now() + Number(b.etaMinutes) * 60e3;
      agent.log("transport.eta", { id: t!.id, minutes: b.etaMinutes });
      agent.save();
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
      },
      msg.nonce,
    );
  }

  // Everything the staff UI polls: transfers with derived status, live capacity,
  // and the tail of the audit chain.
  function receiverView() {
    const state = agent.state;
    const cap = state.capacity as Record<string, { free?: number }>;
    return {
      transfers: transfers().map(view),
      capacity: Object.fromEntries(
        beds.map(b => [b, { state: capacity(b), free: cap[b]?.free, held: holds(b) }]),
      ),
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

  function decide(
    id: string,
    action: string,
    clinician: string,
    reason: string,
    specialistConfirmed: boolean,
  ): Transfer {
    const t = getTransfer(id);
    const s = String(view(t).status);
    need(clinician?.trim(), "clinician name required");

    if (action === "accept") {
      need(["awaiting_clinician", "expired", "revoked", "accepted", "en_route"].includes(s), `cannot accept from ${s}`);
      need(!missing(t).length, "information missing");
      need(specialistConfirmed, "specialist not confirmed");
      need(capacity(String(t.bed), id) === "verified", `capacity is ${capacity(String(t.bed), id)}`);
      t.receipt = {
        requestId: id,
        service: t.service,
        bed: t.bed,
        capacityRef: (agent.state.capacity as Record<string, { ref?: string }>)[String(t.bed)]?.ref,
        authorisedBy: clinician,
        acceptedAt: Date.now(),
        validUntil: Date.now() + VALID,
        reservation: "demo ledger hold",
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
      return set(t, "revoked", { clinician, reason });
    }
    if (action === "arrive") {
      need(t.receipt && !["arrived", "handed_over"].includes(s), "cannot record arrival");
      const active = ["accepted", "en_route"].includes(s);
      if (active) {
        const c = capacityState(String(t.bed));
        c.free = Math.max(0, Number(c.free ?? 0) - 1);
        agent.save();
      }
      return set(t, "arrived", { clinician, acceptanceActive: active });
    }
    need(action === "handover" && s === "arrived", "record arrival first");
    return set(t, "handed_over", { clinician });
  }

  return { capacity, getTransfer, handleA2A, receiverView, setCapacity, decide };
}
