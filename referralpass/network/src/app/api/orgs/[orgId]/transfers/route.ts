import type { Transfer } from "@referralpass/protocol/receiver";
import type { ReferrerTransfer } from "@referralpass/protocol/referrer";
import { hospital, partnerReceivers, withAgentLock } from "@/lib/agents";
import { Denied, member } from "@/lib/auth";
import type { Membership, Org } from "@/lib/store";
import { coordinationEvent } from "@/lib/calendar";
import { route, text } from "@/lib/http";
import { covers, pathOf } from "@/lib/structure";
import { published, storeFor } from "@/lib/structure-store";
import type { Structure } from "@/lib/structure-types";

const VIEW = ["clinician", "coordinator", "bed_manager", "auditor", "owner", "admin"] as const;
const SEND = ["clinician", "coordinator", "owner", "admin"] as const;
const LIVE = ["verified", "suspended"] as const;

// Node types that can plausibly be "the unit a patient leaves from".
const UNIT_TYPES = new Set(["department", "ward", "unit"]);

// A transfer is visible to a scoped member when its unit (the reserved bed's
// node, or the candidate unit recorded at request time) sits inside their
// membership scope. Transfers with no unit info need an unscoped membership.
function visible(t: Transfer, ms: Membership[], s: Structure | null): boolean {
  const nodes = t.destination?.nodeId ? [String(t.destination.nodeId)] : ((t.units as string[] | undefined) ?? (t.unit ? [String(t.unit)] : []));
  return ms.some(m => {
    if (!m.nodeId) return true;
    return !!s && nodes.some(n => covers(s, m.nodeId!, n));
  });
}

// The structure membership scopes are checked against: the draft when one
// exists (edits land there), otherwise the latest published version.
async function scopeStructure(orgId: string): Promise<Structure | null> {
  const data = await storeFor(orgId).load();
  return data.draft ?? Object.values(data.versions).at(-1) ?? null;
}

// An outgoing referral is visible when its recorded source unit sits inside
// the member's scope. Referrals with no recorded unit need an unscoped role.
function outgoingVisible(t: ReferrerTransfer, ms: Membership[], s: Structure | null): boolean {
  return ms.some(m => {
    if (!m.nodeId) return true;
    return !!s && !!t.fromNodeId && covers(s, m.nodeId, String(t.fromNodeId));
  });
}

export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  const { memberships, org } = await member(req, orgId, [...VIEW]);
  const h = await hospital(orgId, { allowPending: true });
  const s = await published(storeFor(orgId));
  const ms = memberships.filter(m => (VIEW as readonly string[]).includes(m.role));
  const wide = ms.some(m => !m.nodeId);
  const view = (await h.receive.receiverView()) as {
    transfers: Transfer[];
    audit: { detail?: { id?: unknown } }[];
    capacity: { beds?: { nodeId?: string }[] };
  } & Record<string, unknown>;

  const incoming = view.transfers.filter(t => visible(t, ms, s));
  const incomingIds = new Set(incoming.map(t => String(t.id)));

  // Outgoing referrals carry patient details too, so they get the same
  // unit scoping as incoming ones.
  const outgoing = (h.refer.outgoingView() as { transfers: ReferrerTransfer[] }).transfers
    .filter(t => outgoingVisible(t, ms, s));
  const outgoingIds = new Set(outgoing.map(t => String(t.id)));

  // The audit chain can contain clinical report text: unit-scoped members
  // only see entries for transfers inside their units.
  const audit = wide
    ? view.audit
    : view.audit.filter(e => {
        const id = String(e.detail?.id ?? "");
        return !!id && (incomingIds.has(id) || outgoingIds.has(id));
      });

  // Capacity lists every bed; scoped members only see beds in their units.
  const capacity = view.capacity;
  if (!wide && Array.isArray(capacity?.beds)) {
    capacity.beds = capacity.beds.filter(b =>
      ms.some(m => {
        if (!m.nodeId || !b.nodeId) return false;
        return !!s && covers(s, m.nodeId, String(b.nodeId));
      }),
    );
  }

  const bedStatus = (await storeFor(orgId).load()).bedStatus;

  // Units the caller may send a referral from: every clinical node inside
  // their send scopes, checked against the same structure POST validates
  // (draft when one exists). Scoped senders with several units must pick one.
  const sendStructure = await scopeStructure(orgId);
  const sendMs = memberships.filter(m => (SEND as readonly string[]).includes(m.role));
  const sendWide = sendMs.some(m => !m.nodeId);
  const sendScopes = [...new Set(sendMs.map(m => m.nodeId).filter((x): x is string => !!x))];
  const inSendScope = (nodeId: string) =>
    sendMs.some(m => !m.nodeId || (!!sendStructure && covers(sendStructure, m.nodeId!, nodeId)));
  const sendUnits = sendStructure
    ? sendStructure.nodes.filter(n => UNIT_TYPES.has(n.type) && inSendScope(n.id))
        .map(n => ({ id: n.id, label: pathOf(sendStructure, n.id).join(" / ") }))
    : [];
  const unitChoices = sendUnits.length
    ? sendUnits
    : sendScopes.map(id => ({ id, label: sendStructure ? pathOf(sendStructure, id).join(" / ") : id }));

  return {
    ...view,
    sendUnits: unitChoices,
    sendUnitRequired: !sendWide && sendScopes.length > 1,
    transfers: incoming.map(t => {
      // A held bed that staff report as not free is flagged for reassignment.
      const st = bedStatus[String(t.destination?.bedId)]?.status;
      return ["accepted", "en_route"].includes(t.status) && st && st !== "available"
        ? { ...t, warning: `held bed is now ${st}: reassign or revoke` }
        : t;
    }),
    audit,
    capacity,
    outgoing: { transfers: outgoing },
    receivers: (LIVE as readonly string[]).includes(org.status) ? await partnerReceivers(orgId) : [],
  };
});

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const action = text(body.action, "action");

  // Outgoing referral actions (this hospital is the referrer).
  if (["request", "info", "eta", "depart", "cancel"].includes(action)) {
    const { email, org, memberships } = await member(req, orgId, [...SEND], { write: true });
    if (action === "request" && org.status === "pending_verification") {
      throw new Denied("hospital is pending verification");
    }
    const id = String(body.id ?? "");
    const s = await scopeStructure(orgId);
    const sendMs = memberships.filter(m => (SEND as readonly string[]).includes(m.role));

    // Every referral mutation runs under the per-org agent-state lock: the
    // latest ledger is reloaded, the operation applied, and all persistence
    // awaited before the response — across every app instance.
    return withAgentLock(orgId, async h => {
      if (action === "request") {
        // Record which unit the patient is leaving from so unit-scoped staff
        // only see their own referrals. Hospital-wide senders may name a unit;
        // a sender scoped to exactly one unit defaults to it.
        let fromNodeId: string | undefined;
        const wanted = body.unitNodeId ? String(body.unitNodeId) : undefined;
        if (wanted) {
          if (!s || !sendMs.some(m => !m.nodeId || covers(s, m.nodeId!, wanted))) {
            throw new Denied("outside your unit");
          }
          fromNodeId = wanted;
        } else if (!sendMs.some(m => !m.nodeId)) {
          const scoped = [...new Set(sendMs.map(m => m.nodeId).filter((x): x is string => !!x))];
          if (scoped.length === 1) fromNodeId = scoped[0];
          else throw new Denied("specify which unit the patient is leaving from");
        }
        return h.refer.requestTransfer({
          receiver: body.receiver,
          patientRef: body.patientRef,
          approvedBy: email,
          service: body.service,
          bed: body.bed,
          urgency: body.urgency,
          consentRef: body.consentRef,
          report: body.report,
          requires: Array.isArray(body.requires) ? body.requires.map(String) : undefined,
          window: body.window,
          fromNodeId,
        });
      }

      // Updates to an existing referral are limited to its source unit.
      const t = h.refer.getTransfer(id);
      if (!outgoingVisible(t, sendMs, s)) throw new Denied("outside your unit");
      if (action === "info") return h.refer.sendInfo(id, String(body.consentRef ?? ""), String(body.report ?? ""));
      if (action === "eta") return h.refer.sendEta(id, Number(body.etaMinutes));
      if (action === "cancel") return h.refer.cancelTransfer(id, String(body.reason ?? ""));
      return h.refer.depart(id, Number(body.etaMinutes));
    }, { allowPending: true });
  }

  // Incoming referral decisions (this hospital is the receiver). Recording
  // arrival or hand-over of a patient already in transit stays allowed while
  // suspended: it changes no capacity, it records what physically happened.
  const care = action === "arrive" || action === "handover";
  const { email, org, memberships } = await member(req, orgId, ["clinician"], { write: !care });
  const id = text(body.id, "id");
  const ms = memberships.filter(m => m.role === "clinician");
  // Same lock as the /a2a path: reload, decide, persist, acknowledge.
  const t = await withAgentLock(orgId, async h => {
    if (ms.every(m => m.nodeId)) {
      const s = await published(storeFor(orgId));
      if (!visible(h.receive.getTransfer(id), ms, s)) throw new Denied("outside your unit");
      if (body.bedId) {
        const node = s?.beds.find(b => b.id === body.bedId)?.nodeId;
        if (!node || !ms.some(m => covers(s!, m.nodeId!, node))) throw new Denied("bed is outside your unit");
      } else if (action === "accept") throw new Denied("choose a bed in your unit");
    }
    return h.receive.decide(
      id,
      action,
      email,
      String(body.reason ?? ""),
      body.specialistConfirmed === true,
      body.bedId ? String(body.bedId) : undefined,
    );
  }, { allowPending: true });
  // Best effort: a Calendar outage must not undo a clinical decision.
  if (action === "accept") await coordinationEvent(org as Org, id).catch(e => console.log("[calendar]", (e as Error).message));
  return { ok: true, status: t.status };
});
