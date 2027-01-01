import { hospital } from "@/lib/agents";
import { member } from "@/lib/auth";
import { coordinationEvent } from "@/lib/calendar";
import { route, text } from "@/lib/http";

export const GET = route<{ orgId: string }>((req, { orgId }) => {
  member(req, orgId, ["clinician", "coordinator", "bed_manager", "auditor"]);
  return hospital(orgId).receiverView();
});

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  if (body.action === "capacity") {
    member(req, orgId, ["bed_manager"]);
    return hospital(orgId).setCapacity(String(body.bed), Number(body.free));
  }
  const { email, org } = member(req, orgId, ["clinician"]);
  const id = text(body.id, "id");
  const t = hospital(orgId).decide(id, text(body.action, "action"), email, String(body.reason ?? ""), body.specialistConfirmed === true);
  // Best effort: a Calendar outage must not undo a clinical decision.
  if (body.action === "accept") await coordinationEvent(org, id).catch(e => console.log("[calendar]", (e as Error).message));
  return { ok: true, status: t.status };
});
