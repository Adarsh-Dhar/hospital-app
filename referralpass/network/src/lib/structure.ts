// Draft editing, validation and publishing for a hospital's structure.
// All mutations run against the draft inside StructureStoreData; publishing
// snapshots the draft as an immutable version and derives org.services.
import crypto from "node:crypto";
import { BED_CATEGORIES, RESOURCE_KINDS, SERVICE_CODES } from "@referralpass/protocol/vocab";
import type {
  Bed,
  BedType,
  Node,
  NodeType,
  Resource,
  Structure,
  StructureStoreData,
} from "./structure-types";

export const NODE_TYPES: NodeType[] = [
  "campus",
  "building",
  "floor",
  "department",
  "ward",
  "unit",
  "room",
];

// Hierarchy depth: a child must sit strictly below its parent. Levels may be
// skipped (campus -> floor is legal) but never go upwards or sideways.
const LEVEL: Record<NodeType, number> = {
  campus: 0,
  building: 1,
  floor: 2,
  department: 3,
  ward: 4,
  unit: 5,
  room: 6,
};

const id = (p: string) => `${p}-${crypto.randomUUID().slice(0, 8)}`;

export function emptyStructure(): Structure {
  return { version: 0, revision: 0, nodes: [], bedTypes: [], beds: [], resources: [] };
}

export function draftOf(data: StructureStoreData): Structure {
  data.draft ??= emptyStructure();
  return data.draft;
}

function bump(data: StructureStoreData, s: Structure): Structure {
  s.revision = ++data.revision;
  return s;
}

const byId = <T extends { id: string }>(list: T[], idv: string) =>
  list.find(x => x.id === idv);

// ---------------------------------------------------------------------------
// Tree helpers (work on any structure: draft or published version)

export function pathOf(s: Structure, nodeId: string): string[] {
  const names: string[] = [];
  let n = byId(s.nodes, nodeId);
  const seen = new Set<string>();
  while (n && !seen.has(n.id)) {
    seen.add(n.id);
    names.unshift(n.name);
    n = n.parentId ? byId(s.nodes, n.parentId) : undefined;
  }
  return names;
}

export function nodePath(s: Structure, nodeId: string): Node[] {
  const out: Node[] = [];
  let n = byId(s.nodes, nodeId);
  const seen = new Set<string>();
  while (n && !seen.has(n.id)) {
    seen.add(n.id);
    out.unshift(n);
    n = n.parentId ? byId(s.nodes, n.parentId) : undefined;
  }
  return out;
}

// Services a node offers: its own codes plus every ancestor's.
export function servicesAt(s: Structure, nodeId: string): string[] {
  const out = new Set<string>();
  for (const n of nodePath(s, nodeId)) for (const c of n.serviceCodes) out.add(c);
  return [...out];
}

export function descendants(s: Structure, nodeId: string): string[] {
  const out: string[] = [];
  const walk = (pid: string) => {
    for (const n of s.nodes.filter(x => x.parentId === pid)) {
      out.push(n.id);
      walk(n.id);
    }
  };
  walk(nodeId);
  return out;
}

// True when `scope` is `node` itself or one of its ancestors: a membership
// scoped to `scope` covers work anywhere inside that subtree.
export function covers(s: Structure, scope: string, node: string): boolean {
  let n: Node | undefined = byId(s.nodes, node);
  const seen = new Set<string>();
  while (n && !seen.has(n.id)) {
    if (n.id === scope) return true;
    seen.add(n.id);
    n = n.parentId ? byId(s.nodes, n.parentId) : undefined;
  }
  return false;
}

export function bedsUnder(s: Structure, nodeId: string): Bed[] {
  const ids = new Set([nodeId, ...descendants(s, nodeId)]);
  return s.beds.filter(b => ids.has(b.nodeId) && b.active);
}

// ---------------------------------------------------------------------------
// Draft mutations. Every one bumps the revision so stale editors are rejected.

function requireRevision(s: Structure, revision?: number) {
  if (revision !== undefined && revision !== s.revision) {
    throw new Error("structure changed since you loaded it — reload and retry");
  }
}

export function addNode(
  data: StructureStoreData,
  input: { parentId?: string | null; type: NodeType; name: string; code?: string; serviceCodes?: string[]; order?: number; revision?: number },
): Node {
  const s = draftOf(data);
  requireRevision(s, input.revision);
  const name = String(input.name ?? "").trim();
  if (!name || name.length > 120) throw new Error("name is required (max 120 characters)");
  if (!NODE_TYPES.includes(input.type)) throw new Error("unknown node type");
  const parent = input.parentId ? byId(s.nodes, input.parentId) : undefined;
  if (input.parentId && !parent) throw new Error("unknown parent");
  if (parent && LEVEL[input.type] <= LEVEL[parent.type]) {
    throw new Error(`${input.type} cannot sit below ${parent.type}`);
  }
  const node: Node = {
    id: id("n"),
    parentId: parent?.id ?? null,
    type: input.type,
    name,
    code: input.code?.trim() || undefined,
    serviceCodes: [...new Set((input.serviceCodes ?? []).map(String))].filter(c =>
      (SERVICE_CODES as readonly string[]).includes(c),
    ),
    active: true,
    order: Number.isInteger(input.order) ? Number(input.order) : s.nodes.length,
  };
  s.nodes.push(node);
  bump(data, s);
  return node;
}

export function updateNode(
  data: StructureStoreData,
  nodeId: string,
  patch: { name?: string; parentId?: string | null; order?: number; active?: boolean; serviceCodes?: string[]; code?: string; revision?: number },
): Node {
  const s = draftOf(data);
  requireRevision(s, patch.revision);
  const n = byId(s.nodes, nodeId);
  if (!n) throw new Error("unknown node");
  if (patch.name !== undefined) {
    const name = String(patch.name).trim();
    if (!name || name.length > 120) throw new Error("name is required (max 120 characters)");
    n.name = name;
  }
  if (patch.code !== undefined) n.code = patch.code.trim() || undefined;
  if (patch.order !== undefined && Number.isInteger(patch.order)) n.order = Number(patch.order);
  if (patch.serviceCodes !== undefined) {
    n.serviceCodes = [...new Set(patch.serviceCodes.map(String))].filter(c =>
      (SERVICE_CODES as readonly string[]).includes(c),
    );
  }
  if (patch.active !== undefined) n.active = Boolean(patch.active);
  if (patch.parentId !== undefined) {
    const parent = patch.parentId ? byId(s.nodes, patch.parentId) : undefined;
    if (patch.parentId && !parent) throw new Error("unknown parent");
    if (parent?.id === n.id) throw new Error("a node cannot parent itself");
    if (parent && LEVEL[n.type] <= LEVEL[parent.type]) {
      throw new Error(`${n.type} cannot sit below ${parent.type}`);
    }
    // Reject moves that would create a cycle: the new parent must not be
    // the node itself or one of its descendants.
    if (parent && descendants(s, n.id).includes(parent.id)) throw new Error("move would create a cycle");
    n.parentId = parent?.id ?? null;
  }
  bump(data, s);
  return n;
}

export function addBedType(
  data: StructureStoreData,
  input: { label: string; category: string; revision?: number },
): BedType {
  const s = draftOf(data);
  requireRevision(s, input.revision);
  const label = String(input.label ?? "").trim();
  if (!label || label.length > 120) throw new Error("label is required (max 120 characters)");
  if (!(BED_CATEGORIES as readonly string[]).includes(input.category)) {
    throw new Error(`unknown bed category — use one of: ${BED_CATEGORIES.join(", ")}`);
  }
  const t: BedType = { id: id("bt"), label, category: input.category };
  s.bedTypes.push(t);
  bump(data, s);
  return t;
}

export function updateBedType(
  data: StructureStoreData,
  bedTypeId: string,
  patch: { label?: string; category?: string; revision?: number },
): BedType {
  const s = draftOf(data);
  requireRevision(s, patch.revision);
  const t = byId(s.bedTypes, bedTypeId);
  if (!t) throw new Error("unknown bed type");
  if (patch.label !== undefined) {
    const label = String(patch.label).trim();
    if (!label || label.length > 120) throw new Error("label is required (max 120 characters)");
    t.label = label;
  }
  if (patch.category !== undefined) {
    if (!(BED_CATEGORIES as readonly string[]).includes(patch.category)) {
      throw new Error(`unknown bed category — use one of: ${BED_CATEGORIES.join(", ")}`);
    }
    t.category = patch.category;
  }
  bump(data, s);
  return t;
}

export function removeBedType(data: StructureStoreData, bedTypeId: string, revision?: number): void {
  const s = draftOf(data);
  requireRevision(s, revision);
  if (s.beds.some(b => b.bedTypeId === bedTypeId)) throw new Error("bed type is in use");
  s.bedTypes = s.bedTypes.filter(t => t.id !== bedTypeId);
  bump(data, s);
}

export function addBeds(
  data: StructureStoreData,
  input: {
    nodeId: string;
    bedTypeId: string;
    codes?: string[];
    prefix?: string;
    from?: number;
    to?: number;
    pad?: number;
    revision?: number;
  },
): Bed[] {
  const s = draftOf(data);
  requireRevision(s, input.revision);
  const node = byId(s.nodes, input.nodeId);
  if (!node) throw new Error("unknown node");
  const bt = byId(s.bedTypes, input.bedTypeId);
  if (!bt) throw new Error("unknown bed type");
  let codes = (input.codes ?? []).map(c => String(c).trim()).filter(Boolean);
  if (!codes.length && input.prefix && Number.isInteger(input.from) && Number.isInteger(input.to)) {
    const from = Number(input.from);
    const to = Number(input.to);
    if (to < from || to - from > 500) throw new Error("invalid bed range");
    const pad = Number.isInteger(input.pad) ? Number(input.pad) : 0;
    codes = Array.from({ length: to - from + 1 }, (_, i) =>
      `${input.prefix}-${String(from + i).padStart(pad, "0")}`,
    );
  }
  if (!codes.length) throw new Error("at least one bed code is required");
  const existing = new Set(s.beds.map(b => b.code));
  const dupe = codes.find(c => existing.has(c));
  if (dupe) throw new Error(`duplicate bed code: ${dupe}`);
  const beds = codes.map(code => ({
    id: id("b"),
    nodeId: node.id,
    code,
    bedTypeId: bt.id,
    capabilities: [] as string[],
    active: true,
  }));
  s.beds.push(...beds);
  bump(data, s);
  return beds;
}

export function updateBed(
  data: StructureStoreData,
  bedId: string,
  patch: { nodeId?: string; bedTypeId?: string; code?: string; active?: boolean; revision?: number },
): Bed {
  const s = draftOf(data);
  requireRevision(s, patch.revision);
  const b = byId(s.beds, bedId);
  if (!b) throw new Error("unknown bed");
  if (patch.nodeId !== undefined) {
    if (!byId(s.nodes, patch.nodeId)) throw new Error("unknown node");
    b.nodeId = patch.nodeId;
  }
  if (patch.bedTypeId !== undefined) {
    if (!byId(s.bedTypes, patch.bedTypeId)) throw new Error("unknown bed type");
    b.bedTypeId = patch.bedTypeId;
  }
  if (patch.code !== undefined) {
    const code = String(patch.code).trim();
    if (!code || code.length > 60) throw new Error("bed code is required (max 60 characters)");
    if (s.beds.some(x => x.id !== b.id && x.code === code)) throw new Error(`duplicate bed code: ${code}`);
    b.code = code;
  }
  if (patch.active !== undefined) b.active = Boolean(patch.active);
  bump(data, s);
  return b;
}

// ---------------------------------------------------------------------------
// Resources (theatres, imaging, labs): bookable shared capacity on a node.

export function addResource(
  data: StructureStoreData,
  input: { nodeId: string; kind: string; label: string; capacity?: number; revision?: number },
): Resource {
  const s = draftOf(data);
  requireRevision(s, input.revision);
  if (!byId(s.nodes, input.nodeId)) throw new Error("unknown node");
  if (!(RESOURCE_KINDS as readonly string[]).includes(input.kind)) {
    throw new Error(`unknown resource kind — use one of: ${RESOURCE_KINDS.join(", ")}`);
  }
  const label = String(input.label ?? "").trim();
  if (!label || label.length > 120) throw new Error("label is required (max 120 characters)");
  const capacity = Number.isInteger(input.capacity) && Number(input.capacity) > 0 ? Number(input.capacity) : 1;
  const r: Resource = { id: id("r"), nodeId: input.nodeId, kind: input.kind, label, capacity, active: true };
  (s.resources ??= []).push(r);
  bump(data, s);
  return r;
}

export function updateResource(
  data: StructureStoreData,
  resourceId: string,
  patch: { nodeId?: string; kind?: string; label?: string; capacity?: number; active?: boolean; revision?: number },
): Resource {
  const s = draftOf(data);
  requireRevision(s, patch.revision);
  const r = (s.resources ?? []).find(x => x.id === resourceId);
  if (!r) throw new Error("unknown resource");
  if (patch.nodeId !== undefined) {
    if (!byId(s.nodes, patch.nodeId)) throw new Error("unknown node");
    r.nodeId = patch.nodeId;
  }
  if (patch.kind !== undefined) {
    if (!(RESOURCE_KINDS as readonly string[]).includes(patch.kind)) {
      throw new Error(`unknown resource kind — use one of: ${RESOURCE_KINDS.join(", ")}`);
    }
    r.kind = patch.kind;
  }
  if (patch.label !== undefined) {
    const label = String(patch.label).trim();
    if (!label || label.length > 120) throw new Error("label is required (max 120 characters)");
    r.label = label;
  }
  if (patch.capacity !== undefined && Number.isInteger(patch.capacity) && patch.capacity > 0) {
    r.capacity = patch.capacity;
  }
  if (patch.active !== undefined) r.active = Boolean(patch.active);
  bump(data, s);
  return r;
}

// ---------------------------------------------------------------------------
// Validation

export function validate(s: Structure): string[] {
  const errors: string[] = [];
  const nodeIds = new Set(s.nodes.map(n => n.id));
  const typeIds = new Set(s.bedTypes.map(t => t.id));
  const codes = new Set<string>();

  for (const n of s.nodes) {
    if (!n.name?.trim()) errors.push(`node ${n.id}: name required`);
    if (n.parentId !== null) {
      const p = byId(s.nodes, n.parentId);
      if (!p) errors.push(`node ${n.id}: unknown parent`);
      else if (LEVEL[n.type] <= LEVEL[p.type]) errors.push(`node ${n.id}: ${n.type} cannot sit below ${p.type}`);
    }
    // Cycle check: walk ancestors.
    const seen = new Set<string>([n.id]);
    let cur = n.parentId ? byId(s.nodes, n.parentId) : undefined;
    while (cur) {
      if (seen.has(cur.id)) {
        errors.push(`node ${n.id}: parent cycle`);
        break;
      }
      seen.add(cur.id);
      cur = cur.parentId ? byId(s.nodes, cur.parentId) : undefined;
    }
    for (const c of n.serviceCodes) {
      if (!(SERVICE_CODES as readonly string[]).includes(c)) errors.push(`node ${n.id}: unknown service ${c}`);
    }
  }
  for (const t of s.bedTypes) {
    if (!(BED_CATEGORIES as readonly string[]).includes(t.category)) {
      errors.push(`bed type ${t.id}: unknown category ${t.category}`);
    }
  }
  for (const b of s.beds) {
    if (!nodeIds.has(b.nodeId)) errors.push(`bed ${b.id}: unknown node`);
    if (!typeIds.has(b.bedTypeId)) errors.push(`bed ${b.id}: unknown bed type`);
    if (codes.has(b.code)) errors.push(`bed ${b.id}: duplicate code ${b.code}`);
    codes.add(b.code);
  }
  for (const r of s.resources ?? []) {
    if (!nodeIds.has(r.nodeId)) errors.push(`resource ${r.id}: unknown node`);
    if (!(RESOURCE_KINDS as readonly string[]).includes(r.kind)) errors.push(`resource ${r.id}: unknown kind ${r.kind}`);
  }
  if (!s.nodes.length) errors.push("structure has no nodes");
  return errors;
}

// Services the whole hospital offers: union of service codes on nodes that
// are active with every ancestor active — a deactivated department must not
// keep advertising its services to partner hospitals.
export function hospitalServices(s: Structure): string[] {
  return [
    ...new Set(
      s.nodes
        .filter(n => nodePath(s, n.id).every(x => x.active))
        .flatMap(n => n.serviceCodes),
    ),
  ];
}

// Bed categories the hospital can actually serve: types used by at least one
// active bed sitting on an active path.
export function bedCategories(s: Structure): string[] {
  const usable = new Set(
    s.beds
      .filter(b => b.active && nodePath(s, b.nodeId).every(n => n.active))
      .map(b => b.bedTypeId),
  );
  return [...new Set(s.bedTypes.filter(t => usable.has(t.id)).map(t => t.category))];
}

// ---------------------------------------------------------------------------
// Publishing

// heldBedIds: beds currently reserved by accepted/en-route incoming referrals.
// A publish may not remove or deactivate one of those.
export function publish(
  data: StructureStoreData,
  heldBedIds: Set<string>,
  by: string,
  opts: { revision?: number } = {},
): { version: number; services: string[] } {
  const draft = draftOf(data);
  // A stale editor must not publish someone else's unreviewed changes.
  requireRevision(draft, opts.revision);
  const errors = validate(draft);
  if (errors.length) throw new Error(`invalid structure: ${errors.slice(0, 5).join("; ")}`);

  // Beds and nodes keep their ids across versions, so a held bed that stays
  // active (even if moved) is fine; only losing it — or deactivating its unit —
  // blocks the publish.
  const servable = (b: { id: string; nodeId: string; active: boolean }) => {
    if (!b.active) return false;
    const path = nodePath(draft, b.nodeId);
    return path.length > 0 && path.every(n => n.active);
  };
  const lost = [...heldBedIds].filter(idv => {
    const b = draft.beds.find(x => x.id === idv);
    return !b || !servable(b);
  });
  if (lost.length) throw new Error(`cannot publish: beds held by active referrals would be removed (${lost.join(", ")})`);

  const version = Math.max(0, ...Object.keys(data.versions).map(Number)) + 1;
  const snapshot: Structure = {
    ...draft,
    version,
    revision: draft.revision,
    publishedBy: by,
    publishedAt: Date.now(),
    nodes: draft.nodes.map(n => ({ ...n, serviceCodes: [...n.serviceCodes] })),
    bedTypes: draft.bedTypes.map(t => ({ ...t })),
    beds: draft.beds.map(b => ({ ...b, capabilities: [...b.capabilities] })),
    resources: (draft.resources ?? []).map(r => ({ ...r })),
  };
  data.versions[version] = snapshot;
  // The draft stays as the working copy for the next revision; only the
  // published snapshot is immutable.
  return { version, services: hospitalServices(snapshot) };
}
