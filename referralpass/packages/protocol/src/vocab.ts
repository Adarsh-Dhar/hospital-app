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
] as const;
export type ServiceCode = (typeof SERVICE_CODES)[number];
