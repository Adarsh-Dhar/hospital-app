import { member } from "@/lib/auth";
import { route, list, text } from "@/lib/http";
import { setResourceLive } from "@/lib/beds";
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

// Operational data: local catalogue, live resource state, teams, on-call
// roster, nurse shifts, active holds and the audit trail. None of this is
// published to partners.
export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  await member(req, orgId, [...READERS]);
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
  };
});

export const POST = route<{ orgId: string }>(async (req, { orgId }, body) => {
  const { email } = await member(req, orgId, [...EDITORS], { write: true });
  const action = text(body.action, "action");

  switch (action) {
    case "catalogue.put": {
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
      break;
    }
    case "catalogue.delete":
      await deleteCatalogueEntry(orgId, text(body.code, "code"));
      break;

    case "resource-state": {
      // Live state for a published resource; scoped to its unit when the
      // caller is unit-scoped.
      const resourceId = text(body.resourceId, "resourceId");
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
      await putTeam({
        id,
        specialty: text(body.specialty, "specialty"),
        nodeIds: list(body.nodeIds),
        members: list(body.members),
      }, orgId);
      break;
    }
    case "team.delete":
      await deleteTeam(orgId, text(body.id, "id"));
      break;

    case "oncall.put": {
      const fromAt = Number(body.fromAt);
      const toAt = Number(body.toAt);
      if (!Number.isFinite(fromAt) || !Number.isFinite(toAt) || toAt <= fromAt) {
        throw new Error("on-call window must be fromAt < toAt");
      }
      await putOnCall({
        id: text(body.id, "id"),
        teamId: text(body.teamId, "teamId"),
        member: text(body.member, "member"),
        fromAt, toAt,
      }, orgId);
      break;
    }
    case "oncall.delete":
      await deleteOnCall(orgId, text(body.id, "id"));
      break;

    case "shift.put": {
      const shift = text(body.shift, "shift");
      if (!["day", "night"].includes(shift)) throw new Error("shift must be day or night");
      const nurses = Number(body.nurses);
      const maxRatio = Number(body.maxRatio);
      if (!Number.isInteger(nurses) || nurses < 0) throw new Error("nurses must be a non-negative integer");
      if (!Number.isFinite(maxRatio) || maxRatio <= 0) throw new Error("maxRatio must be positive");
      await putShift(text(body.nodeId, "nodeId"), shift, nurses, maxRatio, orgId);
      break;
    }
    case "shift.delete":
      await deleteShift(orgId, text(body.nodeId, "nodeId"), text(body.shift, "shift"));
      break;

    default:
      throw new Error(`unknown action: ${action}`);
  }

  await audit(orgId, email, action, { ...body, action: undefined });
  return { ok: true };
});
