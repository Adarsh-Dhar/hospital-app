// Bed-level capacity for the network app: implements the protocol's
// CapacityProvider on top of each hospital's published structure. Feasibility
// comes from assess() — configured, confirmed and unheld only — and accepts
// commit holds transactionally in the v2 store.
import type { AgentContext } from "@referralpass/protocol";
import type { CapacityProvider, CapacityState, Destination, Transfer } from "@referralpass/protocol/receiver";
import { assess, type Assessment } from "./assess";
import {
  assets,
  heldBedIds,
  holds,
  releaseHolds,
  reserveHolds,
  resourceStates,
  setResourceState,
} from "./v2db";
import {
  bedsUnder,
  nodePath,
  pathOf,
  servicesAt,
} from "./structure";
import { storeFor, published } from "./structure-store";
import type { BedStatus, Structure } from "./structure-types";

const STALE = Number(process.env.BED_STALE_MS || 4 * 3600e3);
const HOLD_MS = Number(process.env.BED_HOLD_MS || 7 * 24 * 3600e3);
const ACTIVE_HOLD = ["accepted", "en_route"];

const isFresh = (updatedAt: number | undefined) =>
  !!updatedAt && Date.now() - updatedAt <= STALE;

// A node counts only while it and every ancestor are active.
function activePath(s: Structure, nodeId: string): boolean {
  return nodePath(s, nodeId).every(n => n.active);
}

// Holds are the authority, but transfers accepted before holds existed (or
// whose release was missed) still count via the legacy derivation. Reconcile
// drops hold rows whose transfer is no longer holding.
async function reconcile(orgId: string, agent: AgentContext): Promise<void> {
  const live = new Set<string>();
  const arrived = new Set<string>();
  for (const t of Object.values(agent.state.transfers) as Transfer[]) {
    if (t.direction === "out") continue;
    const status =
      t.status === "accepted" && Date.now() > Number((t.receipt as { validUntil?: number } | undefined)?.validUntil)
        ? "expired"
        : t.status;
    if (ACTIVE_HOLD.includes(String(status))) live.add(t.id);
    else if (status === "arrived") arrived.add(t.id);
  }
  const active = await holds(orgId);
  const releaseAll = new Set<string>();
  const releaseBeds = new Set<string>();
  for (const h of active) {
    if (live.has(h.transferId)) continue;
    // An arrived patient still uses their resources (a ventilator is not
    // freed at the door); those holds last until hand-over. Bed holds are
    // already converted to occupancy, so any leftover bed hold is dropped.
    if (arrived.has(h.transferId)) {
      if (h.kind === "bed") releaseBeds.add(h.transferId);
      continue;
    }
    releaseAll.add(h.transferId);
  }
  for (const id of releaseAll) await releaseHolds(orgId, id);
  for (const id of releaseBeds) await releaseHolds(orgId, id, "bed");
}

function legacyHeldBedIds(agent: AgentContext): Set<string> {
  const out = new Set<string>();
  for (const t of Object.values(agent.state.transfers) as Transfer[]) {
    if (t.direction === "out") continue;
    const status =
      t.status === "accepted" && Date.now() > Number((t.receipt as { validUntil?: number } | undefined)?.validUntil)
        ? "expired"
        : t.status;
    if (ACTIVE_HOLD.includes(String(status)) && t.destination?.bedId) out.add(String(t.destination.bedId));
  }
  return out;
}

const assessFor = (orgId: string, t: { id?: string; service?: unknown; bed?: unknown; requires?: unknown; window?: { startAt: number; endAt: number } }) =>
  assess(orgId, {
    service: String(t.service ?? ""),
    bed: String(t.bed ?? ""),
    requires: Array.isArray(t.requires) ? t.requires.map(String) : undefined,
    window: t.window,
  }, Date.now(), { excludeTransferId: t.id });

export function bedCapacity(agent: AgentContext, orgId: string): CapacityProvider {
  const stateOf = async (a: Assessment): Promise<CapacityState> => {
    if (a.reasons.some(r => r.check === "structure" && !r.ok)) return "unknown";
    if (a.verdict === "feasible") return "verified";
    if (a.verdict === "unconfirmed") return "stale";
    return "unavailable";
  };

  return {
    async accepts(bed, service) {
      const a = await assess(orgId, { service: String(service), bed: String(bed) }, Date.now(), { structuralOnly: true });
      return a.verdict !== "not_possible";
    },

    async explain(t) {
      const a = await assessFor(orgId, t);
      const fail = a.reasons.find(r => r.hard && !r.ok) ?? a.reasons.find(r => !r.ok);
      return fail?.detail ?? "capacity is unconfirmed";
    },

    async state(t): Promise<CapacityState> {
      await reconcile(orgId, agent);
      return stateOf(await assessFor(orgId, t));
    },

    async reserve(t, choice, by) {
      await reconcile(orgId, agent);
      // Re-accepting replaces this transfer's previous holds inside
      // reserveHolds' transaction, so a failed reassignment keeps them.
      const a = await assessFor(orgId, t);
      const pick = choice
        ? a.options.find(o => o.bedId === choice)
        : a.options[0];
      if (!pick) {
        const fail = a.reasons.find(r => r.hard && !r.ok) ?? a.reasons.find(r => !r.ok);
        throw new Error(fail?.detail ?? "no free bed matches this request");
      }
      // Commit the bed and every required resource in one transaction.
      const [rstates, assetList, structure] = await Promise.all([
        resourceStates(orgId),
        assets(orgId),
        published(storeFor(orgId)),
      ]);
      const rstateById = new Map(rstates.map(r => [r.resourceId, r]));
      const assetById = new Map(assetList.map(a => [a.id, a]));
      const modeOf = (kind: string | undefined, mode: string | undefined) =>
        mode ?? (["theatre", "imaging", "laboratory"].includes(kind ?? "") ? "session" : "quantity");
      const assetUsable = (id: string): boolean => {
        const a = assetById.get(id);
        return !!a && a.status === "available" && !(a.maintenanceUntil != null && a.maintenanceUntil > Date.now());
      };
      const capacityOf = (refId: string): number => {
        const asset = assetById.get(refId);
        if (asset) return assetUsable(refId) ? 1 : 0;
        const r = structure?.resources.find(x => x.id === refId);
        const mode = modeOf(r?.kind, r?.mode);
        if (mode === "quantity") return rstateById.get(refId)?.usable ?? 0;
        return ["open", "available", "usable"].includes(rstateById.get(refId)?.status ?? "") ? 1 : 0;
      };
      // Session-mode resources get the transfer's requested window so
      // overlapping bookings conflict while different slots stay bookable.
      // Configured buffers widen the protected span: preparation before the
      // start, cleaning + turnover after the end. Asset holds inherit the
      // window when the asset is session-like: either linked to a session
      // resource or itself a theatre/imaging/lab item.
      const window = t.window;
      const resourceWindow = (refId: string): { startAt?: number; endAt?: number } => {
        if (!window) return {};
        const asset = assetById.get(refId);
        let mode: string | undefined;
        let buf: { prep?: number; clean?: number; turnover?: number } = {};
        if (asset) {
          const linked = asset.resourceId ? structure?.resources.find(x => x.id === asset.resourceId) : undefined;
          mode = linked ? modeOf(linked.kind, linked.mode) : modeOf(asset.equipment, undefined);
          if (linked) buf = { prep: linked.prepBufferMin, clean: linked.cleanBufferMin, turnover: linked.turnoverBufferMin };
        } else {
          const r = structure?.resources.find(x => x.id === refId);
          mode = r ? modeOf(r.kind, r.mode) : undefined;
          if (r) buf = { prep: r.prepBufferMin, clean: r.cleanBufferMin, turnover: r.turnoverBufferMin };
        }
        if (mode !== "session") return {};
        return {
          startAt: window.startAt - (buf.prep ?? 0) * 60e3,
          endAt: window.endAt + ((buf.clean ?? 0) + (buf.turnover ?? 0)) * 60e3,
        };
      };
      await reserveHolds(
        orgId,
        t.id,
        [
          { kind: "bed", refId: pick.bedId, detail: pick.bedCode },
          ...pick.resourceIds.map(id => ({ kind: "resource" as const, refId: id, ...resourceWindow(id) })),
        ],
        Date.now() + HOLD_MS,
        capacityOf,
        by,
      );
      const destination: Destination = {
        version: structure?.version ?? 0,
        path: pick.path,
        nodeId: pick.nodeId,
        bedId: pick.bedId,
        bedCode: pick.bedCode,
      };
      return { ref: `BED-${pick.bedCode}-${Date.now()}`, destination };
    },

    async arrive(t, by) {
      if (!t.destination?.bedId) return;
      // The bed hold becomes live occupancy; other resource holds stay until
      // hand-over (a ventilator is still in use after the patient arrives).
      await releaseHolds(orgId, t.id, "bed", by);
      await storeFor(orgId).saveBeds([{
        bedId: t.destination.bedId,
        status: "occupied",
        updatedAt: Date.now(),
        updatedBy: by ?? "arrival",
      }]);
    },

    async release(t, event, by) {
      // Beds free at arrival (occupied status takes over); everything frees
      // at hand-over, cancel and revoke.
      await releaseHolds(orgId, t.id, event === "arrived" ? "bed" : undefined, by);
    },

    async matchUnits(t) {
      const a = await assessFor(orgId, t);
      const units = [...new Set(a.options.map(o => o.nodeId))];
      if (units.length) return units;
      // Fall back to structural candidates so staff still see where the
      // request could go even while every bed is busy.
      const s = await published(storeFor(orgId));
      if (!s) return [];
      const service = String(t.service ?? "");
      const bedCat = String(t.bed ?? "");
      const out = new Set<string>();
      for (const b of s.beds) {
        if (!b.active || !activePath(s, b.nodeId)) continue;
        const type = s.bedTypes.find(x => x.id === b.bedTypeId);
        if (!type || type.category !== bedCat) continue;
        if (servicesAt(s, b.nodeId).includes(service)) out.add(b.nodeId);
      }
      return [...out];
    },

    async summary() {
      await reconcile(orgId, agent);
      const store = storeFor(orgId);
      const data = await store.load();
      const s = await published(store);
      if (!s) return { beds: [], published: false };
      const [heldRows, rstates, legacy] = await Promise.all([
        heldBedIds(orgId),
        resourceStates(orgId),
        Promise.resolve(legacyHeldBedIds(agent)),
      ]);
      const held = new Set([...heldRows, ...legacy]);
      const stateByResource = new Map(rstates.map(r => [r.resourceId, r]));
      return {
        published: true,
        version: s.version,
        beds: s.beds
          .filter(b => b.active)
          .map(b => {
            const type = s.bedTypes.find(t => t.id === b.bedTypeId);
            const st = data.bedStatus[b.id];
            return {
              id: b.id,
              code: b.code,
              category: type?.category,
              label: type?.label,
              capabilities: b.capabilities ?? [],
              nodeId: b.nodeId,
              path: pathOf(s, b.nodeId),
              status: st?.status ?? "unknown",
              fresh: isFresh(st?.updatedAt),
              held: held.has(b.id),
              free: st?.status === "available" && !held.has(b.id),
            };
          }),
        resources: (s.resources ?? [])
          .filter(r => r.active && activePath(s, r.nodeId))
          .map(r => {
            const st = stateByResource.get(r.id);
            return {
              id: r.id,
              kind: r.kind,
              type: r.type ?? r.kind,
              mode: r.mode,
              label: r.label,
              capacity: r.capacity,
              quantity: r.quantity,
              capabilities: r.capabilities ?? [],
              nodeId: r.nodeId,
              path: pathOf(s, r.nodeId),
              status: st?.status ?? "unknown",
              usable: st?.usable,
              fresh: isFresh(st?.updatedAt),
            };
          }),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Staff-facing bed operations used by the API routes.

export async function listBeds(orgId: string) {
  const store = storeFor(orgId);
  const data = await store.load();
  const s = await published(store);
  if (!s) return { published: false, beds: [] as unknown[] };
  const held = await heldBedIds(orgId);
  return {
    published: true,
    version: s.version,
    beds: s.beds
      .filter(b => b.active)
      .map(b => {
        const type = s.bedTypes.find(t => t.id === b.bedTypeId);
        const st = data.bedStatus[b.id];
        return {
          id: b.id,
          code: b.code,
          category: type?.category,
          label: type?.label,
          capabilities: b.capabilities ?? [],
          nodeId: b.nodeId,
          path: pathOf(s, b.nodeId),
          status: st?.status ?? "unknown",
          fresh: isFresh(st?.updatedAt),
          held: held.has(b.id),
          free: st?.status === "available" && !held.has(b.id),
        };
      }),
  };
}

export async function setBedStatus(orgId: string, bedId: string, status: string, by: string) {
  if (!["available", "occupied", "cleaning", "blocked"].includes(status)) {
    throw new Error("invalid bed status");
  }
  const store = storeFor(orgId);
  const s = await published(store);
  if (!s || !s.beds.some(b => b.id === bedId && b.active)) throw new Error("unknown bed");
  await store.saveBeds([{ bedId, status: status as BedStatus["status"], updatedAt: Date.now(), updatedBy: by }]);
  return { ok: true };
}

// Live state for a non-bed resource (theatre open/closed, ventilator count).
export async function setResourceLive(
  orgId: string,
  resourceId: string,
  status: string,
  usable: number | undefined,
  by: string,
) {
  const s = await published(storeFor(orgId));
  const r = s?.resources.find(x => x.id === resourceId && x.active);
  if (!s || !r) throw new Error("unknown resource");
  const allowed = ["unknown", "open", "closed", "maintenance", "available", "occupied", "usable"];
  if (!allowed.includes(status)) throw new Error(`invalid resource status — use one of: ${allowed.join(", ")}`);
  await setResourceState(orgId, resourceId, status, usable, by);
  return { ok: true };
}

// Confirm every bed under a unit at once: refreshes freshness without
// changing occupancy.
export async function confirmUnit(orgId: string, nodeId: string, by: string) {
  const store = storeFor(orgId);
  const data = await store.load();
  const s = await published(store);
  if (!s) throw new Error("no published structure");
  const beds = bedsUnder(s, nodeId);
  if (!beds.length) throw new Error("no beds in this unit");
  await store.saveBeds(
    beds.map(b => ({
      bedId: b.id,
      status: (data.bedStatus[b.id]?.status ?? "unknown") as BedStatus["status"],
      updatedAt: Date.now(),
      updatedBy: by,
    })),
  );
  return { ok: true, confirmed: beds.length };
}

// After publishing, make sure every bed has a fresh status entry so a new
// structure doesn't start life "stale".
export async function primeBedStatus(orgId: string, by: string) {
  const store = storeFor(orgId);
  const data = await store.load();
  const s = await published(store);
  if (!s) return;
  await store.saveBeds(
    s.beds
      .filter(b => !data.bedStatus[b.id])
      .map(b => ({ bedId: b.id, status: "unknown" as const, updatedAt: Date.now(), updatedBy: by })),
  );
}
