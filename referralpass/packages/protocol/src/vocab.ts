// Shared vocabulary: hospitals pick their own labels, but referrals travel as
// these stable codes so Hospital A's "ICU" can match Hospital B's "CCU bed".
export const BED_CATEGORIES = [
  "icu",
  "hdu",
  "general",
  "nicu",
  "picu",
  "isolation",
  "maternity",
] as const;
export type BedCategory = (typeof BED_CATEGORIES)[number];

export const SERVICE_CODES = [
  "cardiology",
  "neurosurgery",
  "trauma",
  "neurology",
  "paediatrics",
  "general_medicine",
  "general_surgery",
  "orthopaedics",
  "oncology",
  "psychiatry",
  "dermatology",
  "ent",
  "ophthalmology",
  "urology",
  "gynaecology",
  "emergency",
  "radiology",
  "pathology",
] as const;
export type ServiceCode = (typeof SERVICE_CODES)[number];

// Shared resources attached to a node: theatres, imaging suites, labs.
// Like beds they are capacity the hospital advertises, but they are booked
// per session rather than per patient stay.
export const RESOURCE_KINDS = [
  "theatre",
  "imaging",
  "laboratory",
  "pharmacy",
  "other",
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
