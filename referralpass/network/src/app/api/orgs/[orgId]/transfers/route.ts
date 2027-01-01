import type { Transfer } from "@referralpass/protocol/receiver";
import { hospital, partnerReceivers } from "@/lib/agents";
import { Denied, member } from "@/lib/auth";
import type { Membership } from "@/lib/store";
import { coordinationEvent } from "@/lib/calendar";
import { route, text } from "@/lib/http";
import { covers } from "@/lib/structure";
import { published, storeFor } from "@/lib/structure-store";
import type { Structure } from "@/lib/structure-types";

const VIEW = ["clinician", "coordinator", "bed_manager", "auditor"] as const;
const SEND = ["clinician", "coordinator"] as const;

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

export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  const { memberships, org } = member(req, orgId, [...VIEW]);
  const h = hospital(orgId);
  const s = published(storeFor(orgId));
  const ms = memberships.filter(m => (VIEW as readonly string[]).includes(m.role));
  const view = h.receive.receiverView() as { transfers: Transfer[] } & Record<string, unknown>;
  return {
    ...view,
    transfers: view.transfers.filter(t => visible(t, ms, s)).map(t => {
      // A held bed that staff report as not free is flagged for reassignment.
      const st = storeFor(orgId).load().bedStatus[String(t.destination?.bedId)]?.status;
      return ["accepted", "en_route"].includes(t.status) && st && st !== "available"
        ? { ...t, warning: `held bed is now ${st}: reassign or revoke` }
        : t;
    }),
    outgoing: h.refer.outgoingView(),
    receivers: org.status === "verified" ? await partnerReceivers(orgId) : [],
  };
});

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const action = text(body.action, "action");
  const h = hospital(orgId);

  // Outgoing referral actions (this hospital is the referrer).
  if (["request", "info", "eta", "depart"].includes(action)) {
    const { email } = member(req, orgId, [...SEND], { write: true });
    const id = String(body.id ?? "");
    if (action === "request") {
      return h.refer.requestTransfer({
        receiver: body.receiver,
        patientRef: body.patientRef,
        approvedBy: body.approvedBy ?? email,
        service: body.service,
        bed: body.bed,
        urgency: body.urgency,
        consentRef: body.consentRef,
        report: body.report,
      });
    }
    if (action === "info") return h.refer.sendInfo(id, String(body.consentRef ?? ""), String(body.report ?? ""));
    if (action === "eta") return h.refer.sendEta(id, Number(body.etaMinutes));
    return h.refer.depart(id, Number(body.etaMinutes));
  }

  // Incoming referral decisions (this hospital is the receiver).
  const { email, org, memberships } = member(req, orgId, ["clinician"], { write: true });
  const id = text(body.id, "id");
  const ms = memberships.filter(m => m.role === "clinician");
  if (ms.every(m => m.nodeId)) {
    const s = published(storeFor(orgId));
    if (!visible(h.receive.getTransfer(id), ms, s)) throw new Denied("outside your unit");
    if (body.bedId) {
      const node = s?.beds.find(b => b.id === body.bedId)?.nodeId;
      if (!node || !ms.some(m => covers(s!, m.nodeId!, node))) throw new Denied("bed is outside your unit");
    } else if (action === "accept") throw new Denied("choose a bed in your unit");
  }
  const t = h.receive.decide(
    id,
    action,
    email,
    String(body.reason ?? ""),
    body.specialistConfirmed === true,
    body.bedId ? String(body.bedId) : undefined,
  );
  // Best effort: a Calendar outage must not undo a clinical decision.
  if (action === "accept") await coordinationEvent(org, id).catch(e => console.log("[calendar]", (e as Error).message));
  return { ok: true, status: t.status };
});
