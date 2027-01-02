// Draft editing, validation and publishing for a hospital's structure.
// All mutations run against the draft inside StructureStoreData; publishing
// snapshots the draft as an immutable version and derives org.services.
import crypto from "node:crypto";
import { BED_CATEGORIES, CAPABILITY_CODES, RESOURCE_KINDS, RESOURCE_MODES, SERVICE_CODES } from "@referralpass/protocol/vocab";
import type { ResourceMode } from "@referralpass/protocol/vocab";
import type {
  Bed,
  BedType,
  Hours,
  Node,
  NodeType,
  Offering,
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

// A code is either a core vocab entry or a hospital-local "local:<slug>"
// code that maps to a core parent in the catalogue. Whether a local code
// exists (and under which kind) is checked against the catalogue at the API
// layer; here we only check the shape so drafts can hold them.
const isLocalCode = (c: string) => /^local:[a-z0-9][a-z0-9-]{0,60}$/.test(c);

export const isServiceCode = (c: string) =>
  (SERVICE_CODES as readonly string[]).includes(c) || isLocalCode(c);

const isCapabilityCode = (c: string) =>
  (CAPABILITY_CODES as readonly string[]).includes(c) || isLocalCode(c);

export const isBedCategoryCode = (c: string) =>
  (BED_CATEGORIES as readonly string[]).includes(c) || isLocalCode(c);

const isResourceTypeCode = (c: string) =>
  (RESOURCE_KINDS as readonly string[]).includes(c) || isLocalCode(c);

// Offering resource requirements name a resource type (kind or catalogue
// resource_type/capability code); service and capability codes stay accepted
// for backwards compatibility with drafts written before kinds were checked.
const isResourceRequirement = (c: string) =>
  isResourceTypeCode(c) || isCapabilityCode(c) || isServiceCode(c);

const cleanHours = (h: unknown): Hours => {
  if (h === "always" || h === undefined || h === null) return "always";
  const o = h as { days?: unknown; open?: unknown; close?: unknown };
  const days = Array.isArray(o.days) ? [...new Set(o.days.map(Number).filter(d => d >= 0 && d <= 6))] : [];
  const open = Number(o.open);
  const close = Number(o.close);
  // close < open is an overnight window (e.g. 22:00 -> 06:00); close === open
  // would be a zero- or 24-hour window, which is ambiguous, so it stays invalid.
  if (
    !days.length || !Number.isFinite(open) || !Number.isFinite(close) ||
    open < 0 || open >= 1440 || close < 0 || close > 1440 || close === open
  ) {
    throw new Error("invalid hours — need days[], open/close minutes (close may be earlier for overnight windows)");
  }
  return { days, open, close };
};

export function emptyStructure(): Structure {
  return { version: 0, revision: 0, nodes: [], bedTypes: [], beds: [], resources: [], offerings: [] };
}

export function draftOf(data: StructureStoreData): Structure {
  data.draft ??= emptyStructure();
  // Migrate drafts written before v2 fields existed.
  data.draft.resources ??= [];
  data.draft.offerings ??= [];
  for (const b of data.draft.beds) b.capabilities ??= [];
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

// Services a node offers: its own codes plus every ancestor's, including
// service offerings (raw codes; local codes resolve to their core parent at
// match/publish time via the catalogue resolver).
export function servicesAt(s: Structure, nodeId: string): string[] {
  const out = new Set<string>();
  const ids = new Set(nodePath(s, nodeId).map(n => n.id));
  for (const n of nodePath(s, nodeId)) for (const c of n.serviceCodes) out.add(c);
  for (const o of s.offerings ?? []) if (ids.has(o.nodeId)) out.add(o.service);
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
  input: { parentId?: string | null; type: NodeType; name: string; code?: string; displayLabel?: string; serviceCodes?: string[]; order?: number; revision?: number },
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
    displayLabel: input.displayLabel?.trim() || undefined,
    serviceCodes: [...new Set((input.serviceCodes ?? []).map(String))].filter(isServiceCode),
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
  patch: { name?: string; parentId?: string | null; order?: number; active?: boolean; serviceCodes?: string[]; code?: string; displayLabel?: string; revision?: number },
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
  if (patch.displayLabel !== undefined) n.displayLabel = patch.displayLabel.trim() || undefined;
  if (patch.order !== undefined && Number.isInteger(patch.order)) n.order = Number(patch.order);
  if (patch.serviceCodes !== undefined) {
    n.serviceCodes = [...new Set(patch.serviceCodes.map(String))].filter(isServiceCode);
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
  if (!isBedCategoryCode(input.category)) {
    throw new Error(`unknown bed category — use one of: ${BED_CATEGORIES.join(", ")} or a local: catalogue code`);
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
    if (!isBedCategoryCode(patch.category)) {
      throw new Error(`unknown bed category — use one of: ${BED_CATEGORIES.join(", ")} or a local: catalogue code`);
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
    capabilities?: string[];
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
  const capabilities = [...new Set((input.capabilities ?? []).map(String))].filter(isCapabilityCode);
  const beds = codes.map(code => ({
    id: id("b"),
    nodeId: node.id,
    code,
    bedTypeId: bt.id,
    capabilities: [...capabilities],
    active: true,
  }));
  s.beds.push(...beds);
  bump(data, s);
  return beds;
}

export function updateBed(
  data: StructureStoreData,
  bedId: string,
  patch: { nodeId?: string; bedTypeId?: string; code?: string; active?: boolean; capabilities?: string[]; revision?: number },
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
  if (patch.capabilities !== undefined) {
    b.capabilities = [...new Set(patch.capabilities.map(String))].filter(isCapabilityCode);
  }
  bump(data, s);
  return b;
}

// ---------------------------------------------------------------------------
// Resources (theatres, imaging, labs): bookable shared capacity on a node.

// Default commitment mode per legacy kind: theatres, imaging and labs are
// booked per session; pharmacies and misc equipment are counted in units.
const defaultMode = (kind: string): ResourceMode =>
  ["theatre", "imaging", "laboratory"].includes(kind) ? "session" : "quantity";

const cleanCapabilities = (v: unknown): string[] =>
  [...new Set((Array.isArray(v) ? v : []).map(String))].filter(isCapabilityCode);

// Buffer minutes must be non-negative integers; absent/invalid clears them.
const cleanBuffer = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 24 * 60 ? n : undefined;
};

const cleanClosedDays = (v: unknown): number[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const days = [...new Set(v.map(Number).filter(d => Number.isInteger(d) && d >= 0 && d <= 6))];
  return days.length ? days : undefined;
};

export function addResource(
  data: StructureStoreData,
  input: {
    nodeId: string;
    kind: string;
    label: string;
    capacity?: number;
    mode?: string;
    type?: string;
    capabilities?: string[];
    quantity?: number;
    hours?: unknown;
    prepBufferMin?: unknown;
    cleanBufferMin?: unknown;
    turnoverBufferMin?: unknown;
    closedDays?: unknown;
    revision?: number;
  },
): Resource {
  const s = draftOf(data);
  requireRevision(s, input.revision);
  if (!byId(s.nodes, input.nodeId)) throw new Error("unknown node");
  if (!(RESOURCE_KINDS as readonly string[]).includes(input.kind)) {
    throw new Error(`unknown resource kind — use one of: ${RESOURCE_KINDS.join(", ")}`);
  }
  const mode = (input.mode ?? defaultMode(input.kind)) as ResourceMode;
  if (!(RESOURCE_MODES as readonly string[]).includes(mode)) {
    throw new Error(`unknown resource mode — use one of: ${RESOURCE_MODES.join(", ")}`);
  }
  const label = String(input.label ?? "").trim();
  if (!label || label.length > 120) throw new Error("label is required (max 120 characters)");
  const capacity = Number.isInteger(input.capacity) && Number(input.capacity) > 0 ? Number(input.capacity) : 1;
  const quantity = Number.isInteger(input.quantity) && Number(input.quantity) > 0 ? Number(input.quantity) : capacity;
  const r: Resource = {
    id: id("r"),
    nodeId: input.nodeId,
    kind: input.kind,
    label,
    capacity,
    active: true,
    mode,
    type: input.type?.trim() || input.kind,
    capabilities: cleanCapabilities(input.capabilities),
    quantity: mode === "quantity" ? quantity : undefined,
    hours: cleanHours(input.hours),
    prepBufferMin: cleanBuffer(input.prepBufferMin),
    cleanBufferMin: cleanBuffer(input.cleanBufferMin),
    turnoverBufferMin: cleanBuffer(input.turnoverBufferMin),
    closedDays: cleanClosedDays(input.closedDays),
  };
  (s.resources ??= []).push(r);
  bump(data, s);
  return r;
}

export function updateResource(
  data: StructureStoreData,
  resourceId: string,
  patch: {
    nodeId?: string;
    kind?: string;
    label?: string;
    capacity?: number;
    mode?: string;
    type?: string;
    capabilities?: string[];
    quantity?: number;
    hours?: unknown;
    prepBufferMin?: unknown;
    cleanBufferMin?: unknown;
    turnoverBufferMin?: unknown;
    closedDays?: unknown;
    active?: boolean;
    revision?: number;
  },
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
  if (patch.mode !== undefined) {
    if (!(RESOURCE_MODES as readonly string[]).includes(patch.mode)) {
      throw new Error(`unknown resource mode — use one of: ${RESOURCE_MODES.join(", ")}`);
    }
    r.mode = patch.mode as ResourceMode;
  }
  if (patch.type !== undefined) r.type = patch.type.trim() || r.kind;
  if (patch.capabilities !== undefined) r.capabilities = cleanCapabilities(patch.capabilities);
  if (patch.quantity !== undefined && Number.isInteger(patch.quantity) && patch.quantity > 0) {
    r.quantity = patch.quantity;
  }
  if (patch.hours !== undefined) r.hours = cleanHours(patch.hours);
  if (patch.prepBufferMin !== undefined) r.prepBufferMin = cleanBuffer(patch.prepBufferMin);
  if (patch.cleanBufferMin !== undefined) r.cleanBufferMin = cleanBuffer(patch.cleanBufferMin);
  if (patch.turnoverBufferMin !== undefined) r.turnoverBufferMin = cleanBuffer(patch.turnoverBufferMin);
  if (patch.closedDays !== undefined) r.closedDays = cleanClosedDays(patch.closedDays);
  if (patch.active !== undefined) r.active = Boolean(patch.active);
  bump(data, s);
  return r;
}

// ---------------------------------------------------------------------------
// Service offerings: a service on a node plus the conditions the agent must
// verify before promising it (hours, on-call specialty, required resources).

export function addOffering(
  data: StructureStoreData,
  input: { nodeId: string; service: string; hours?: unknown; needsTeam?: string; needsResources?: string[]; revision?: number },
): Offering {
  const s = draftOf(data);
  requireRevision(s, input.revision);
  if (!byId(s.nodes, input.nodeId)) throw new Error("unknown node");
  const service = String(input.service ?? "").trim();
  if (!isServiceCode(service)) throw new Error("unknown service code");
  const o: Offering = {
    id: id("o"),
    nodeId: input.nodeId,
    service,
    hours: cleanHours(input.hours),
    needsTeam: input.needsTeam?.trim() || undefined,
    needsResources: [...new Set((input.needsResources ?? []).map(String))].filter(Boolean).slice(0, 20),
  };
  (s.offerings ??= []).push(o);
  bump(data, s);
  return o;
}

export function updateOffering(
  data: StructureStoreData,
  offeringId: string,
  patch: { nodeId?: string; service?: string; hours?: unknown; needsTeam?: string | null; needsResources?: string[]; revision?: number },
): Offering {
  const s = draftOf(data);
  requireRevision(s, patch.revision);
  const o = (s.offerings ?? []).find(x => x.id === offeringId);
  if (!o) throw new Error("unknown offering");
  if (patch.nodeId !== undefined) {
    if (!byId(s.nodes, patch.nodeId)) throw new Error("unknown node");
    o.nodeId = patch.nodeId;
  }
  if (patch.service !== undefined) {
    const service = String(patch.service).trim();
    if (!isServiceCode(service)) throw new Error("unknown service code");
    o.service = service;
  }
  if (patch.hours !== undefined) o.hours = cleanHours(patch.hours);
  if (patch.needsTeam !== undefined) o.needsTeam = patch.needsTeam?.trim() || undefined;
  if (patch.needsResources !== undefined) {
    o.needsResources = [...new Set(patch.needsResources.map(String))].filter(Boolean).slice(0, 20);
  }
  bump(data, s);
  return o;
}

export function removeOffering(data: StructureStoreData, offeringId: string, revision?: number): void {
  const s = draftOf(data);
  requireRevision(s, revision);
  s.offerings = (s.offerings ?? []).filter(o => o.id !== offeringId);
  bump(data, s);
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
      if (!isServiceCode(c)) errors.push(`node ${n.id}: unknown service ${c}`);
    }
  }
  for (const t of s.bedTypes) {
    if (!isBedCategoryCode(t.category)) {
      errors.push(`bed type ${t.id}: unknown category ${t.category}`);
    }
  }
  for (const b of s.beds) {
    if (!nodeIds.has(b.nodeId)) errors.push(`bed ${b.id}: unknown node`);
    if (!typeIds.has(b.bedTypeId)) errors.push(`bed ${b.id}: unknown bed type`);
    if (codes.has(b.code)) errors.push(`bed ${b.id}: duplicate code ${b.code}`);
    for (const c of b.capabilities ?? []) {
      if (!isCapabilityCode(c)) errors.push(`bed ${b.id}: unknown capability ${c}`);
    }
    codes.add(b.code);
  }
  for (const r of s.resources ?? []) {
    if (!nodeIds.has(r.nodeId)) errors.push(`resource ${r.id}: unknown node`);
    if (!(RESOURCE_KINDS as readonly string[]).includes(r.kind)) errors.push(`resource ${r.id}: unknown kind ${r.kind}`);
    if (r.mode && !(RESOURCE_MODES as readonly string[]).includes(r.mode)) errors.push(`resource ${r.id}: unknown mode ${r.mode}`);
    for (const c of r.capabilities ?? []) {
      if (!isCapabilityCode(c)) errors.push(`resource ${r.id}: unknown capability ${c}`);
    }
  }
  for (const o of s.offerings ?? []) {
    if (!nodeIds.has(o.nodeId)) errors.push(`offering ${o.id}: unknown node`);
    if (!isServiceCode(o.service)) errors.push(`offering ${o.id}: unknown service ${o.service}`);
    for (const c of o.needsResources ?? []) {
      if (!isResourceRequirement(c)) errors.push(`offering ${o.id}: unknown resource requirement ${c}`);
    }
  }
  if (!s.nodes.length) errors.push("structure has no nodes");
  return errors;
}

// Services the whole hospital offers: union of service codes and offerings on
// nodes that are active with every ancestor active — a deactivated department
// must not keep advertising its services to partner hospitals. `resolve`
// maps local catalogue codes to their core parent so partners only ever see
// shared codes.
export function hospitalServices(s: Structure, resolve?: (code: string) => string): string[] {
  const r = resolve ?? ((c: string) => c);
  return [
    ...new Set(
      s.nodes
        .filter(n => nodePath(s, n.id).every(x => x.active))
        .flatMap(n => n.serviceCodes)
        .concat((s.offerings ?? []).filter(o => nodePath(s, o.nodeId).every(x => x.active)).map(o => o.service))
        .map(r),
    ),
  ];
}

// Bed categories the hospital can actually serve: types used by at least one
// active bed sitting on an active path. `resolve` maps local catalogue codes
// to their core parent so partners only ever see shared codes.
export function bedCategories(s: Structure, resolve?: (code: string) => string): string[] {
  const r = resolve ?? ((c: string) => c);
  const usable = new Set(
    s.beds
      .filter(b => b.active && nodePath(s, b.nodeId).every(n => n.active))
      .map(b => b.bedTypeId),
  );
  return [...new Set(s.bedTypes.filter(t => usable.has(t.id)).map(t => r(t.category)))];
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
    beds: draft.beds.map(b => ({ ...b, capabilities: [...(b.capabilities ?? [])] })),
    resources: (draft.resources ?? []).map(r => ({ ...r, capabilities: [...(r.capabilities ?? [])] })),
    offerings: (draft.offerings ?? []).map(o => ({ ...o, needsResources: [...(o.needsResources ?? [])] })),
  };
  data.versions[version] = snapshot;
  // The draft stays as the working copy for the next revision; only the
  // published snapshot is immutable.
  return { version, services: hospitalServices(snapshot) };
}
