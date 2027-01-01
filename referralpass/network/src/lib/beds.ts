// Bed-level capacity for the network app: implements the protocol's
// CapacityProvider on top of each hospital's published structure. Bed status
// is live data (confirmed by staff, per unit) and survives republishing.
import type { AgentContext } from "@referralpass/protocol";
import type { CapacityProvider, CapacityState, Destination, Transfer } from "@referralpass/protocol/receiver";
import { storeFor, published } from "./structure-store";
import {
  bedsUnder,
  nodePath,
  pathOf,
  servicesAt,
} from "./structure";
import type { Bed, BedStatus, Structure } from "./structure-types";

const STALE = Number(process.env.BED_STALE_MS || 4 * 3600e3);
const ACTIVE_HOLD = ["accepted", "en_route"];

const live = async (orgId: string) => {
  const store = storeFor(orgId);
  return { store, data: await store.load(), structure: await published(store) };
};

function isFresh(st: BedStatus | undefined): boolean {
  return !!st && st.status !== "unknown" && Date.now() - st.updatedAt <= STALE;
}

// A node counts only while it and every ancestor are active.
function activePath(s: Structure, nodeId: string): boolean {
  return nodePath(s, nodeId).every(n => n.active);
}

function heldBedIds(agent: AgentContext): Set<string> {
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

interface Candidate {
  bed: Bed;
  type: { id: string; label: string; category: string };
  nodeId: string;
  path: string[];
}

// Beds that could serve a (bed category, service) request at all.
function candidates(s: Structure, bedCategory: string, service: string): Candidate[] {
  const out: Candidate[] = [];
  for (const bed of s.beds) {
    if (!bed.active) continue;
    const type = s.bedTypes.find(t => t.id === bed.bedTypeId);
    if (!type || type.category !== bedCategory) continue;
    if (!activePath(s, bed.nodeId)) continue;
    if (!servicesAt(s, bed.nodeId).includes(service)) continue;
    out.push({ bed, type, nodeId: bed.nodeId, path: pathOf(s, bed.nodeId) });
  }
  return out;
}

function bedState(c: Candidate, data: Awaited<ReturnType<typeof live>>["data"], held: Set<string>) {
  const st = data.bedStatus[c.bed.id];
  const free = st?.status === "available" && !held.has(c.bed.id);
  return { st, fresh: isFresh(st), free };
}

export function bedCapacity(agent: AgentContext, orgId: string): CapacityProvider {
  const match = async (t: Pick<Transfer, "bed" | "service">): Promise<Candidate[]> => {
    const { structure } = await live(orgId);
    if (!structure) return [];
    return candidates(structure, String(t.bed), String(t.service));
  };

  return {
    async accepts(bed, service) {
      return (await match({ bed, service } as Transfer)).length > 0;
    },

    async state(t): Promise<CapacityState> {
      const { data, structure } = await live(orgId);
      if (!structure) return "unknown";
      const cs = await match(t);
      if (!cs.length) return "unknown";
      const held = heldBedIds(agent);
      held.delete(t.id); // re-accepting must not block on its own hold
      const states = cs.map(c => bedState(c, data, held));
      if (states.some(x => x.fresh && x.free)) return "verified";
      if (states.some(x => !x.fresh)) return "stale";
      return "unavailable";
    },

    async reserve(t, choice) {
      const { data, structure } = await live(orgId);
      if (!structure) throw new Error("no published structure");
      const held = heldBedIds(agent);
      held.delete(t.id); // re-accepting the same transfer must not block itself
      const cs = (await match(t)).filter(c => {
        const x = bedState(c, data, held);
        return x.fresh && x.free;
      });
      const pick = choice ? cs.find(c => c.bed.id === choice) : cs[0];
      if (!pick) throw new Error("no free bed matches this request");
      const destination: Destination = {
        version: structure.version,
        path: pick.path,
        nodeId: pick.nodeId,
        bedId: pick.bed.id,
        bedCode: pick.bed.code,
      };
      return { ref: `BED-${pick.bed.code}-${Date.now()}`, destination };
    },

    async arrive(t) {
      if (!t.destination?.bedId) return;
      await storeFor(orgId).saveBeds([{
        bedId: t.destination.bedId,
        status: "occupied",
        updatedAt: Date.now(),
        updatedBy: "arrival",
      }]);
    },

    async matchUnits(t) {
      return [...new Set((await match(t)).map(c => c.nodeId))];
    },

    async summary() {
      const { data, structure } = await live(orgId);
      if (!structure) return { beds: [], published: false };
      const held = heldBedIds(agent);
      return {
        published: true,
        version: structure.version,
        beds: structure.beds
          .filter(b => b.active)
          .map(b => {
            const type = structure.bedTypes.find(t => t.id === b.bedTypeId);
            const x = bedState({ bed: b, type: type!, nodeId: b.nodeId, path: [] }, data, held);
            return {
              id: b.id,
              code: b.code,
              category: type?.category,
              label: type?.label,
              nodeId: b.nodeId,
              path: pathOf(structure, b.nodeId),
              status: x.st?.status ?? "unknown",
              fresh: x.fresh,
              held: held.has(b.id),
              free: x.free,
            };
          }),
        resources: (structure.resources ?? [])
          .filter(r => r.active && activePath(structure, r.nodeId))
          .map(r => ({
            id: r.id,
            kind: r.kind,
            label: r.label,
            capacity: r.capacity,
            nodeId: r.nodeId,
            path: pathOf(structure, r.nodeId),
          })),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Staff-facing bed operations used by the API routes.

export async function listBeds(orgId: string) {
  const { data, structure } = await live(orgId);
  if (!structure) return { published: false, beds: [] as unknown[] };
  // Holds need the live agent; routes that show holds use the provider summary.
  const held = new Set<string>();
  return {
    published: true,
    version: structure.version,
    beds: structure.beds
      .filter(b => b.active)
      .map(b => {
        const type = structure.bedTypes.find(t => t.id === b.bedTypeId);
        const st = data.bedStatus[b.id];
        return {
          id: b.id,
          code: b.code,
          category: type?.category,
          label: type?.label,
          nodeId: b.nodeId,
          path: pathOf(structure, b.nodeId),
          status: st?.status ?? "unknown",
          fresh: isFresh(st),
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

// Beds reserved by live incoming referrals — publish uses this to refuse
// removing a bed someone is being sent to.
export function heldBedIdsFor(agent: AgentContext): Set<string> {
  return heldBedIds(agent);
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
