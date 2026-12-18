/**
 * Certification agency codes, shared by the database enum and server-side
 * consumers. `src/db/schema.ts` builds its `pgEnum` from this array, so there
 * is one list: a widening lands in the enum, the zod
 * `z.enum(certificationAgency.enumValues)` parsers and the dropdown at once.
 * The order here is the order rendered, and the diver bundle's
 * `common.certification.agencies.*` is read as a key built from `CertificationAgency`,
 * so an agency without its translation is a compile error, not a blank option.
 */
export const CERTIFICATION_AGENCIES = [
  "padi",
  "ssi",
  "naui",
  "sdi",
  "tdi",
  "cmas",
  "raid",
  "gue",
  "bsac",
  "nss_cds",
  "nacd",
  "iantd",
  "other",
] as const;

export const DIVE_SPECIALTIES = ["deep", "wreck", "night", "drysuit", "cavern"] as const;

export function isDiveSpecialty(value: string): value is (typeof DIVE_SPECIALTIES)[number] {
  return DIVE_SPECIALTIES.some((specialty) => specialty === value);
}

/**
 * "I am not certified", the answer that is not a certification level: a value
 * the select accepts, never a rung on the five-rung ladder `certificationRank`
 * sorts and `trip-admission.ts` asserts against. No ordinal is stated here
 * because the option's position would drift if it moved.
 *
 * It lives here, import-free, rather than beside the parser in
 * `src/lib/certifications/dive-declaration.ts`, because that module reaches zod and
 * `./rate-limit` (`node:crypto`); a client component importing this one string
 * would pull a polyfilled crypto stack into the first load of the public diver
 * pages. `dive-declaration.ts` re-exports it, so there is one definition.
 *
 * The wire value is namespaced away from the level codes so nothing can
 * `as CertificationLevel` it by accident.
 */
export const NO_CERTIFICATION_ANSWER = "none_declared";
