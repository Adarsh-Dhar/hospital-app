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
  // Booking protection around a reserved window, in minutes: preparation is
  // subtracted before startAt; cleaning and turnover are added after endAt.
  // Only meaningful for session/occupancy modes.
  prepBufferMin?: number;
  cleanBufferMin?: number;
  turnoverBufferMin?: number;
  // Weekdays (0=Sunday, org time zone) on which the resource is never
  // bookable — e.g. a theatre closed Sundays.
  closedDays?: number[];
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

// Nurse staffing for a unit. `shift` is a slug ("day", "night" or a custom
// name). Rows without startMin/endMin are legacy day/night entries evaluated
// against the 07:00–19:00 window in the hospital's time zone; rows with a
// window are evaluated on their own days/hours. `members`/`supervisor` are
// informational roster data; `effectiveFrom`/`effectiveTo` bound the
// definition in time. Staffing is advisory (warning) until ratios are
// enforced.
export interface Shift {
  orgId: string;
  nodeId: string;
  shift: string;
  nurses: number;
  maxRatio: number; // patients per nurse
  startMin?: number; // custom window start, minutes-of-day (org tz)
  endMin?: number; // custom window end; endMin < startMin means overnight
  days?: number[]; // weekdays the shift applies (0=Sunday); empty = every day
  members?: string[]; // assigned nurse emails
  supervisor?: string;
  effectiveFrom?: number; // epoch ms
  effectiveTo?: number; // epoch ms
}

// A commitment: one row per held bed unit or resource unit for a transfer.
// Holds are the authority on what is committed; they expire with the
// acceptance and are released on cancel, revoke, arrive or hand-over.
// Session-mode resources may carry a reserved window [startAt, endAt); a
// hold without a window blocks the resource for its whole lifetime.
export interface Hold {
  orgId: string;
  id: string;
  transferId: string;
  kind: "bed" | "resource";
  refId: string; // bed id or resource id
  qty?: number; // units committed (quantity-mode resources)
  detail?: string;
  startAt?: number; // reserved window start (session resources)
  endAt?: number; // reserved window end
  createdAt: number;
  expiresAt: number;
  releasedAt?: number;
  // Authenticated staff identity behind the commit (session email), never
  // client- or model-supplied. createdBy/confirmedBy are set at reserve;
  // releasedBy at release. System- and peer-initiated releases stay unset.
  createdBy?: string;
  confirmedBy?: string;
  releasedBy?: string;
}

// A clinician's specialty credential as recorded by the hospital. For the
// synthetic demonstration `status` is set manually; real deployments would
// verify against a registration body. Coverage only counts credentials that
// are verified, unexpired and matching the team's specialty.
export interface StaffCredential {
  orgId: string;
  email: string;
  specialty: string;
  status: "verified" | "unverified" | "expired" | "revoked";
  credentialRef?: string;
  expiresAt?: number;
  updatedAt: number;
  updatedBy: string;
}

// An individual inventoried asset — one specific ventilator or theatre
// microscope, not an anonymous capacity count. `equipment` is a resource
// type or capability code; `resourceId`/`nodeId` optionally tie the asset to
// a structure resource/unit. Feasibility only counts assets whose status is
// "available" and which are not inside a maintenance window.
export interface EquipmentAsset {
  orgId: string;
  id: string;
  resourceId?: string;
  nodeId?: string;
  assetTag: string;
  equipment: string;
  manufacturer?: string;
  model?: string;
  serial?: string;
  department?: string;
  capabilities: string[];
  location?: string;
  status: "available" | "in_use" | "maintenance" | "out_of_service" | "retired";
  condition?: string;
  lastInspectionAt?: number;
  nextMaintenanceAt?: number;
  maintenanceUntil?: number; // epoch ms; asset is down while now < this
  responsible?: string;
  createdAt: number;
  updatedAt: number;
  updatedBy: string;
}

export interface AuditEvent {
  orgId: string;
  seq: number;
  at: number;
  actor: string;
  action: string;
  detail?: Record<string, unknown>;
}
