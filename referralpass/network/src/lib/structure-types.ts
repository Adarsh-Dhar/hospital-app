// Hospital structure model: each hospital builds its own org tree
// (campus -> building -> floor -> department -> ward -> unit -> room) and
// attaches labelled bed types, individual beds, service offerings and
// bookable resources to it.
import type { ResourceMode } from "@referralpass/protocol/vocab";

export type NodeType =
  | "campus"
  | "building"
  | "floor"
  | "department"
  | "ward"
  | "unit"
  | "room";

// Opening hours for an offering or resource: either "always" or a weekly
// window. days are JS day numbers (0=Sunday); minutes are minutes-of-day.
export interface WeeklyHours {
  days: number[];
  open: number; // minutes from midnight
  close: number;
}
export type Hours = WeeklyHours | "always";

export interface Node {
  id: string;
  parentId: string | null;
  type: NodeType;
  name: string;
  // Optional local display name for the level itself is not supported; this
  // lets a hospital relabel a node without changing its type ("Wing A").
  displayLabel?: string;
  code?: string;
  serviceCodes: string[];
  active: boolean;
  order: number;
}

export interface BedType {
  id: string;
  label: string;
  category: string;
}

export interface Bed {
  id: string;
  nodeId: string;
  code: string;
  bedTypeId: string;
  capabilities: string[];
  active: boolean;
}

// A service offering attaches a service to a node with the operational
// conditions the agent must verify: opening hours, a specialty that must be
// on call, and resource types that must be usable.
export interface Offering {
  id: string;
  nodeId: string;
  service: string;
  hours: Hours;
  needsTeam?: string; // specialty the covering team must have
  needsResources?: string[]; // resource type codes that must be usable
}

// A bookable shared resource (theatre, imaging suite, lab, equipment) attached
// to a node. `mode` says how it is committed:
//   occupancy — one patient until release (bed-like)
//   session   — a time slot
//   quantity  — a countable number of units
// `type` is a catalogue resource_type code; `kind` is kept for compatibility.
export interface Resource {
  id: string;
  nodeId: string;
  kind: string;
  label: string;
  capacity: number;
  active: boolean;
  mode?: ResourceMode;
  type?: string;
  capabilities?: string[];
  quantity?: number;
  hours?: Hours;
}

// A Structure is one immutable published version. version 0 / revision track
// the editable draft; published snapshots keep version >= 1.
export interface Structure {
  version: number;
  revision: number;
  nodes: Node[];
  bedTypes: BedType[];
  beds: Bed[];
  resources: Resource[];
  offerings: Offering[];
  // Set on published snapshots only.
  publishedBy?: string;
  publishedAt?: number;
}

// Live bed state lives outside versions so publishing never resets it.
export interface BedStatus {
  bedId: string;
  status: "unknown" | "available" | "occupied" | "cleaning" | "blocked";
  updatedAt: number;
  updatedBy: string;
}

export interface StructureStoreData {
  revision: number;
  draft: Structure | null;
  versions: Record<number, Structure>;
  bedStatus: Record<string, BedStatus>;
}

// ---------------------------------------------------------------------------
// Operational data (v2): lives in the SQLite store, not in structure versions.
// These are local configuration and live state — partners never see them.

// A hospital-local catalogue entry: a code that maps to a core parent so it
// can be shown to partners under the parent's name without becoming a new
// shared code.
export interface CatalogueEntry {
  orgId: string;
  code: string;
  kind: "service" | "bed_category" | "resource_type" | "capability";
  label: string;
  parent: string; // core code, required for local entries
}

// Latest live state of a non-bed resource. `usable` is the free count for
// quantity-mode resources; `status` covers occupancy/session modes.
export interface ResourceState {
  orgId: string;
  resourceId: string;
  status: "unknown" | "open" | "closed" | "maintenance" | "available" | "occupied" | "usable";
  usable?: number;
  updatedAt: number;
  updatedBy: string;
}

// A specialty team covering a set of units; members are staff emails.
export interface Team {
  orgId: string;
  id: string;
  specialty: string;
  nodeIds: string[];
  members: string[];
}

// One on-call assignment: which team member covers a team over a window.
export interface OnCall {
  orgId: string;
  id: string;
  teamId: string;
  member: string;
  fromAt: number;
  toAt: number;
}

// Nurse staffing for a unit per shift: headcount and the maximum patient
// ratio the unit tolerates. Staffing is advisory (warning) until ratios are
// enforced.
export interface Shift {
  orgId: string;
  nodeId: string;
  shift: "day" | "night";
  nurses: number;
  maxRatio: number; // patients per nurse
}

// A commitment: one row per held bed unit or resource unit for a transfer.
// Holds are the authority on what is committed; they expire with the
// acceptance and are released on cancel, revoke, arrive or hand-over.
export interface Hold {
  orgId: string;
  id: string;
  transferId: string;
  kind: "bed" | "resource";
  refId: string; // bed id or resource id
  qty?: number; // units committed (quantity-mode resources)
  detail?: string;
  createdAt: number;
  expiresAt: number;
  releasedAt?: number;
}

export interface AuditEvent {
  orgId: string;
  seq: number;
  at: number;
  actor: string;
  action: string;
  detail?: Record<string, unknown>;
}
