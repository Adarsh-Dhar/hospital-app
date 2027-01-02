import { member, type MemberContext } from "@/lib/auth";
import { route, list, text } from "@/lib/http";
import { setResourceLive } from "@/lib/beds";
import { published, storeFor } from "@/lib/structure-store";
import type { Role } from "@/lib/store";
import {
  audit,
  auditEvents,
  catalogue,
  deleteCatalogueEntry,
  deleteOnCall,
  deleteShift,
  deleteTeam,
  holds,
  onCall,
  putCatalogueEntry,
  putOnCall,
  putShift,
  putTeam,
  resourceStates,
  shifts,
  teams,
} from "@/lib/v2db";

const READERS = ["owner", "admin", "structure_manager", "coordinator", "clinician", "bed_manager"] as const;
const EDITORS = ["owner", "admin", "structure_manager"] as const;
// Live resource state is also a bed manager's job, scoped to their unit.
const LIVE_EDITORS = ["owner", "admin", "structure_manager", "bed_manager"] as const;

// Operational data: local catalogue, live resource state, teams, on-call
// roster, nurse shifts, active holds and the audit trail. None of this is
// published to partners.
export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  const { org } = await member(req, orgId, [...READERS]);
  const [catalogueEntries, resourceState, teamList, callList, shiftList, holdList, events] = await Promise.all([
    catalogue(orgId), resourceStates(orgId), teams(orgId), onCall(orgId), shifts(orgId), holds(orgId), auditEvents(orgId),
  ]);
  return {
    catalogue: catalogueEntries,
    resourceState,
    teams: teamList,
    onCall: callList,
    shifts: shiftList,
    holds: holdList,
    audit: events,
    members: Object.entries(org.members).map(([email, ms]) => ({
      email,
      roles: ms.map(m => m.role),
    })),
  };
});

// Every affected unit must be inside the caller's scope. An empty list means
// a hospital-wide object, which needs a hospital-wide membership.
async function scoped(
  req: Request,
  orgId: string,
  nodeIds: (string | undefined)[],
  roles: readonly Role[] = EDITORS,
): Promise<MemberContext> {
  const ids = [...new Set(nodeIds.filter((x): x is string => !!x))];
  if (!ids.length) return member(req, orgId, [...roles], { write: true, wide: true });
  let ctx: MemberContext | null = null;
  for (const nodeId of ids) ctx = await member(req, orgId, [...roles], { write: true, nodeId });
  return ctx!;
}

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const action = text(body.action, "action");
  let email = "";

  switch (action) {
    case "catalogue.put":
    case "catalogue.delete": {
      // The catalogue is hospital-wide: local codes are understood
      // org-wide, so only an unscoped editor may change it.
      ({ email } = await member(req, orgId, [...EDITORS], { write: true, wide: true }));
      if (action === "catalogue.put") {
        const entry = {
          code: text(body.code, "code"),
          kind: text(body.kind, "kind") as "service" | "bed_category" | "resource_type" | "capability",
          label: text(body.label, "label"),
          parent: text(body.parent, "parent"),
        };
        if (!["service", "bed_category", "resource_type", "capability"].includes(entry.kind)) {
          throw new Error("unknown catalogue kind");
        }
        await putCatalogueEntry(entry, orgId);
      } else {
        await deleteCatalogueEntry(orgId, text(body.code, "code"));
      }
      break;
    }

    case "resource-state": {
      // Live state for a published resource; a unit-scoped caller (including
      // bed managers) may only touch resources inside their unit.
      const resourceId = text(body.resourceId, "resourceId");
      const s = await published(storeFor(orgId));
      const nodeId = s?.resources.find(r => r.id === resourceId)?.nodeId;
      ({ email } = await member(req, orgId, [...LIVE_EDITORS], { write: true, live: true, nodeId }));
      await setResourceLive(
        orgId, resourceId,
        text(body.status, "status"),
        Number.isInteger(body.usable) ? Number(body.usable) : undefined,
        email,
      );
      break;
    }

    case "team.put": {
      const id = text(body.id, "id");
      const nodeIds = list(body.nodeIds);
      const members = list(body.members);
      const { email: e, org } = await member(req, orgId, [...EDITORS], { write: true });
      email = e;
      // Members must be real organisation members — typed emails are not
      // enough to put someone on call.
      const strangers = members.filter(m => !Object.hasOwn(org.members, m));
      if (strangers.length) throw new Error(`not organisation members: ${strangers.join(", ")}`);
      await scoped(req, orgId, nodeIds);
      await putTeam({
        id,
        specialty: text(body.specialty, "specialty"),
        nodeIds,
        members,
      }, orgId);
      break;
    }
    case "team.delete": {
      const id = text(body.id, "id");
      const team = (await teams(orgId)).find(t => t.id === id);
      ({ email } = await scoped(req, orgId, team?.nodeIds ?? []));
      await deleteTeam(orgId, id);
      break;
    }

    case "oncall.put": {
      const fromAt = Number(body.fromAt);
      const toAt = Number(body.toAt);
      if (!Number.isFinite(fromAt) || !Number.isFinite(toAt) || toAt <= fromAt) {
        throw new Error("on-call window must be fromAt < toAt");
      }
      const teamId = text(body.teamId, "teamId");
      const memberEmail = text(body.member, "member");
      const team = (await teams(orgId)).find(t => t.id === teamId);
      if (!team) throw new Error("unknown team");
      if (!team.members.includes(memberEmail)) {
        throw new Error(`${memberEmail} is not on team ${teamId}`);
      }
      ({ email } = await scoped(req, orgId, team.nodeIds));
      await putOnCall({
        id: text(body.id, "id"),
        teamId,
        member: memberEmail,
        fromAt, toAt,
      }, orgId);
      break;
    }
    case "oncall.delete": {
      const id = text(body.id, "id");
      const entry = (await onCall(orgId)).find(o => o.id === id);
      const team = entry ? (await teams(orgId)).find(t => t.id === entry.teamId) : undefined;
      ({ email } = await scoped(req, orgId, team?.nodeIds ?? []));
      await deleteOnCall(orgId, id);
      break;
    }

    case "shift.put": {
      const shift = text(body.shift, "shift");
      if (!["day", "night"].includes(shift)) throw new Error("shift must be day or night");
      const nurses = Number(body.nurses);
      const maxRatio = Number(body.maxRatio);
      if (!Number.isInteger(nurses) || nurses < 0) throw new Error("nurses must be a non-negative integer");
      if (!Number.isFinite(maxRatio) || maxRatio <= 0) throw new Error("maxRatio must be positive");
      const nodeId = text(body.nodeId, "nodeId");
      ({ email } = await scoped(req, orgId, [nodeId]));
      await putShift(nodeId, shift, nurses, maxRatio, orgId);
      break;
    }
    case "shift.delete": {
      const nodeId = text(body.nodeId, "nodeId");
      ({ email } = await scoped(req, orgId, [nodeId]));
      await deleteShift(orgId, nodeId, text(body.shift, "shift"));
      break;
    }

    default:
      throw new Error(`unknown action: ${action}`);
  }

  await audit(orgId, email, action, { ...body, action: undefined });
  return { ok: true };
});
