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

// How a resource is committed. occupancy = one patient until release;
// session = a time slot; quantity = a countable number of units.
export const RESOURCE_MODES = ["occupancy", "session", "quantity"] as const;
export type ResourceMode = (typeof RESOURCE_MODES)[number];

// Core capability codes. A bed or resource declares the codes it supports;
// a referral may require a subset. Local (hospital-invented) capabilities map
// to a core parent in the catalogue and can only satisfy requirements inside
// the same hospital — they never travel to a partner.
export const CAPABILITY_CODES = [
  "ventilator",
  "isolation_capable",
  "bariatric",
  "neonatal",
  "negative_pressure",
  "seizure_monitoring",
  "trauma_ready",
] as const;
export type CapabilityCode = (typeof CAPABILITY_CODES)[number];

// Protocol version of the capability manifest. Receivers declare this so a
// referrer never sends `requires` to a hospital that would silently drop it.
export const PROTOCOL_SCHEMA_VERSION = 2;
