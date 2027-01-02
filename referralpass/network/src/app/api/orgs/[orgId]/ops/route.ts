import { member, type MemberContext } from "@/lib/auth";
import { route, list, text } from "@/lib/http";
import { setResourceLive } from "@/lib/beds";
import { published, storeFor } from "@/lib/structure-store";
import type { Role } from "@/lib/store";
import {
  assets,
  audit,
  auditEvents,
  catalogue,
  deleteAsset,
  deleteCatalogueEntry,
  deleteOnCall,
  deleteShift,
  deleteStaffCredential,
  deleteTeam,
  holdHistory,
  holds,
  onCall,
  putAsset,
  putCatalogueEntry,
  putOnCall,
  putShift,
  putStaffCredential,
  putTeam,
  releaseHold,
  resourceStates,
  shifts,
  staffCredentials,
  teams,
} from "@/lib/v2db";
import type { Structure } from "@/lib/structure-types";

const READERS = ["owner", "admin", "structure_manager", "coordinator", "clinician", "bed_manager"] as const;
const EDITORS = ["owner", "admin", "structure_manager"] as const;
// Live resource state is also a bed manager's job, scoped to their unit.
const LIVE_EDITORS = ["owner", "admin", "structure_manager", "bed_manager"] as const;

// Operational data: local catalogue, live resource state, teams, on-call
// roster, nurse shifts, active holds and the audit trail. None of this is
// published to partners.
export const GET = route<{ orgId: string }>(async (req, { orgId }) => {
  const { org } = await member(req, orgId, [...READERS]);
  const includeHistory = new URL(req.url).searchParams.get("history") === "1";
  const [catalogueEntries, resourceState, teamList, callList, shiftList, holdList, events, staff, assetList, holdHist] = await Promise.all([
    catalogue(orgId), resourceStates(orgId), teams(orgId), onCall(orgId), shifts(orgId), holds(orgId), auditEvents(orgId), staffCredentials(orgId), assets(orgId),
    includeHistory ? holdHistory(orgId) : Promise.resolve([]),
  ]);
  return {
    catalogue: catalogueEntries,
    resourceState,
    teams: teamList,
    onCall: callList,
    shifts: shiftList,
    staff,
    assets: assetList,
    holds: holdList,
    holdHistory: holdHist,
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

// A local catalogue code is "in use" when any draft or published structure
// references local:<code> — in service codes, bed categories, resource
// types/kinds, capabilities, offering services, team specialties or resource
// requirements. Deleting or re-mapping such a code would silently change
// what partners are offered, so it is refused.
async function localCodeInUse(orgId: string, code: string): Promise<boolean> {
  const data = await storeFor(orgId).load();
  const needle = `local:${code}`;
  // The slug boundary matters: local:stepdown must not match local:stepdown-2.
  const re = new RegExp(`${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9-]|$)`);
  const structs = [data.draft, ...Object.values(data.versions)].filter((x): x is Structure => !!x);
  return structs.some(s => re.test(JSON.stringify(s)));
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
        // Re-mapping kind or parent of a code already used by a structure
        // would change published semantics — refuse instead of migrating.
        const existing = (await catalogue(orgId)).find(c => c.code === entry.code);
        if (existing && (existing.kind !== entry.kind || existing.parent !== entry.parent) && await localCodeInUse(orgId, entry.code)) {
          throw new Error(`local:${entry.code} is used by the structure — remove it from structures before re-mapping`);
        }
        await putCatalogueEntry(entry, orgId);
      } else {
        const code = text(body.code, "code");
        if (await localCodeInUse(orgId, code)) {
          throw new Error(`local:${code} is used by the structure — remove it from structures before deleting`);
        }
        await deleteCatalogueEntry(orgId, code);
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
      // Specialist teams provide on-call clinical cover: every member must
      // hold the clinician role, not merely be a hospital member.
      const nonClinicians = members.filter(m => !org.members[m]?.some(x => x.role === "clinician"));
      if (nonClinicians.length) throw new Error(`not clinicians: ${nonClinicians.join(", ")}`);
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
      const ctx = await scoped(req, orgId, team.nodeIds);
      email = ctx.email;
      if (!ctx.org.members[memberEmail.toLowerCase()]?.some(m => m.role === "clinician")) {
        throw new Error(`${memberEmail} does not hold the clinician role`);
      }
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

    case "staff.put": {
      // Specialty credentials are hospital-wide staff data.
      const { email: e, org } = await member(req, orgId, [...EDITORS], { write: true, wide: true });
      email = e;
      const memberEmail = text(body.email, "email").toLowerCase();
      if (!Object.hasOwn(org.members, memberEmail)) throw new Error("not an organisation member");
      const expiresAt = body.expiresAt === undefined || body.expiresAt === null ? undefined : Number(body.expiresAt);
      if (expiresAt !== undefined && !Number.isFinite(expiresAt)) throw new Error("expiresAt must be epoch milliseconds");
      await putStaffCredential(orgId, {
        email: memberEmail,
        specialty: text(body.specialty, "specialty"),
        status: text(body.status, "status"),
        credentialRef: body.credentialRef !== undefined ? String(body.credentialRef) : undefined,
        expiresAt,
      }, email);
      break;
    }
    case "staff.delete": {
      const { email: e } = await member(req, orgId, [...EDITORS], { write: true, wide: true });
      email = e;
      await deleteStaffCredential(orgId, text(body.email, "email"), text(body.specialty, "specialty"));
      break;
    }

    case "shift.put": {
      const shift = text(body.shift, "shift");
      if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(shift)) throw new Error("shift must be a lowercase slug");
      const nurses = Number(body.nurses);
      const maxRatio = Number(body.maxRatio);
      if (!Number.isInteger(nurses) || nurses < 0) throw new Error("nurses must be a non-negative integer");
      if (!Number.isFinite(maxRatio) || maxRatio <= 0) throw new Error("maxRatio must be positive");
      const nodeId = text(body.nodeId, "nodeId");
      ({ email } = await scoped(req, orgId, [nodeId]));
      const minute = (v: unknown, name: string) => {
        if (v === undefined || v === null || v === "") return undefined;
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 1439) throw new Error(`${name} must be minutes-of-day 0–1439`);
        return n;
      };
      const startMin = minute(body.startMin, "startMin");
      const endMin = minute(body.endMin, "endMin");
      if ((startMin === undefined) !== (endMin === undefined)) throw new Error("startMin and endMin must be set together");
      if (startMin !== undefined && startMin === endMin) throw new Error("startMin and endMin must differ");
      const days = body.days === undefined ? undefined : list(body.days).map(Number);
      if (days && (days.some(d => !Number.isInteger(d) || d < 0 || d > 6))) throw new Error("days must be weekday numbers 0–6");
      const num = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
      for (const [v, name] of [[body.effectiveFrom, "effectiveFrom"], [body.effectiveTo, "effectiveTo"], [body.lastInspectionAt, "lastInspectionAt"], [body.nextMaintenanceAt, "nextMaintenanceAt"], [body.maintenanceUntil, "maintenanceUntil"]] as const) {
        if (v !== undefined && v !== null && v !== "" && !Number.isFinite(Number(v))) throw new Error(`${name} must be epoch milliseconds`);
      }
      await putShift({
        nodeId, shift, nurses, maxRatio, startMin, endMin, days,
        members: body.members !== undefined ? list(body.members) : undefined,
        supervisor: body.supervisor !== undefined && body.supervisor !== "" ? String(body.supervisor) : undefined,
        effectiveFrom: num(body.effectiveFrom), effectiveTo: num(body.effectiveTo),
      }, orgId);
      break;
    }
    case "shift.delete": {
      const nodeId = text(body.nodeId, "nodeId");
      ({ email } = await scoped(req, orgId, [nodeId]));
      await deleteShift(orgId, nodeId, text(body.shift, "shift"));
      break;
    }

    case "asset.put": {
      // Inventory is hospital-wide, but links into the structure must point
      // at real published nodes/resources inside the caller's scope.
      const s = await published(storeFor(orgId));
      const nodeId = body.nodeId ? String(body.nodeId) : undefined;
      const resourceId = body.resourceId ? String(body.resourceId) : undefined;
      if (nodeId && !s?.nodes.some(n => n.id === nodeId)) throw new Error("unknown nodeId");
      if (resourceId && !s?.resources.some(r => r.id === resourceId)) throw new Error("unknown resourceId");
      if (resourceId && nodeId && s?.resources.find(r => r.id === resourceId)?.nodeId !== nodeId) {
        throw new Error("resourceId does not belong to nodeId");
      }
      ({ email } = await member(req, orgId, [...EDITORS], { write: true, wide: true }));
      const num = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : Number(v));
      await putAsset(orgId, {
        id: body.id ? String(body.id) : undefined,
        resourceId, nodeId,
        assetTag: body.assetTag !== undefined ? text(body.assetTag, "assetTag") : body.id ? undefined : text(body.assetTag, "assetTag"),
        equipment: body.equipment !== undefined ? text(body.equipment, "equipment") : body.id ? undefined : text(body.equipment, "equipment"),
        manufacturer: body.manufacturer ? String(body.manufacturer) : undefined,
        model: body.model ? String(body.model) : undefined,
        serial: body.serial ? String(body.serial) : undefined,
        department: body.department ? String(body.department) : undefined,
        capabilities: body.capabilities !== undefined ? list(body.capabilities) : undefined,
        location: body.location ? String(body.location) : undefined,
        status: body.status ? String(body.status) : undefined,
        condition: body.condition ? String(body.condition) : undefined,
        lastInspectionAt: num(body.lastInspectionAt),
        nextMaintenanceAt: num(body.nextMaintenanceAt),
        maintenanceUntil: num(body.maintenanceUntil),
        responsible: body.responsible ? String(body.responsible) : undefined,
      }, email);
      break;
    }
    case "asset.delete": {
      ({ email } = await member(req, orgId, [...EDITORS], { write: true, wide: true }));
      await deleteAsset(orgId, text(body.id, "id"));
      break;
    }

    case "hold.release": {
      // A hold points at a bed or resource in the published structure; scope
      // the caller to that unit when it can be resolved, else require wide.
      const holdId = text(body.id, "id");
      const allHolds = await holdHistory(orgId);
      const hold = allHolds.find(h => h.id === holdId);
      if (!hold) throw new Error("unknown hold");
      const s = await published(storeFor(orgId));
      let nodeId =
        hold.kind === "resource"
          ? s?.resources.find(r => r.id === hold.refId)?.nodeId ?? s?.beds.find(b => b.id === hold.refId)?.nodeId
          : s?.beds.find(b => b.id === hold.refId)?.nodeId;
      if (nodeId === undefined && hold.kind === "resource") {
        // Asset holds reference an equipment_assets row, not a resource.
        const asset = (await assets(orgId)).find(a => a.id === hold.refId);
        nodeId = asset?.nodeId ?? (asset?.resourceId ? s?.resources.find(r => r.id === asset.resourceId)?.nodeId : undefined);
      }
      ({ email } = await member(req, orgId, [...LIVE_EDITORS], { write: true, live: true, nodeId, wide: nodeId === undefined }));
      const ok = await releaseHold(orgId, holdId, email);
      if (!ok) throw new Error("hold is already released");
      break;
    }

    default:
      throw new Error(`unknown action: ${action}`);
  }

  await audit(orgId, email, action, { ...body, action: undefined });
  return { ok: true };
});
