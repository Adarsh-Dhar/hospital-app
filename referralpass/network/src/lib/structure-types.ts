// Hospital structure model: each hospital builds its own org tree
// (campus -> building -> floor -> department -> ward -> unit -> room) and
// attaches labelled bed types and individual beds to it.

export type NodeType =
  | "campus"
  | "building"
  | "floor"
  | "department"
  | "ward"
  | "unit"
  | "room";

export interface Node {
  id: string;
  parentId: string | null;
  type: NodeType;
  name: string;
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

// A bookable shared resource (theatre, imaging suite, lab) attached to a
// node. capacity is how many sessions it can run at once.
export interface Resource {
  id: string;
  nodeId: string;
  kind: string;
  label: string;
  capacity: number;
  active: boolean;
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
