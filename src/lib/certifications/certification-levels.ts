/**
 * **The certification ladder, on its own, importing nothing**.
 *
 * Apart from `./readiness.ts` for a bundle reason: `src/i18n/readiness-labels.ts`
 * needs one value from it (`REQUIRABLE_CERTIFICATION_LEVELS`), and importing
 * `readiness.ts` for that held the waiver and medical copy in the first load of
 * the public diver pages and `/offline-manifest`. Message-bundle copy only, no
 * diver's answers. The same seam shape as `./certification-options.ts` and
 * `./course-limits.ts`.
 *
 * `readiness.ts` re-exports everything here, so no caller changes. **Keep this
 * file free of imports**: the lint rule `importFreeLeaf` (scripts/lint-rules/)
 * fails if it grows one, because this edge has been cut before
 * and grew back.
 */

/**
 * The five-rung certification ladder. Labels for these live in the message
 * bundles (`src/i18n/readiness-labels.ts` maps each code to a translation key),
 * never here: this states facts about ordering and gates, `src/app` chooses
 * words. This ordered tuple is also the runtime source for validators that
 * accept any held or awarded rung.
 */
export const CERTIFICATION_LEVELS = [
  "open_water",
  "advanced_open_water",
  "rescue",
  "divemaster",
  "instructor",
] as const;

export type CertificationLevel = (typeof CERTIFICATION_LEVELS)[number];

export function isCertificationLevel(value: string): value is CertificationLevel {
  return CERTIFICATION_LEVELS.some((level) => level === value);
}

/**
 * **What a site or a trip may demand of a diver — the top of it is Rescue.**
 *
 * Deliberately a different set from {@link CertificationLevel}, which is what a
 * person can *hold*. Divemaster and Instructor are working ratings: crew hold
 * them, `src/lib/training/course-ratios.ts` counts them, and an instructor-led session
 * is gated on one being assigned. None of that is a shop telling a paying
 * diver to hold a professional rating to board a charter, which is the only
 * thing this list is for.
 *
 * It stops at Rescue because Rescue is the highest *modelled* recreational
 * rung. Master Scuba Diver is not one: MSD is Rescue plus five specialties
 * plus fifty dives, which a linear ladder cannot express, and the import path
 * deliberately files it under `level_not_gated`
 * (ADR 20260725-imported-card-sighting).
 *
 * The `satisfies` is the same guard `DECLARABLE_CERTIFICATION_LEVELS` carries:
 * a rung spelled wrong here is a compile error rather than a requirement
 * nobody can pick.
 */
export const REQUIRABLE_CERTIFICATION_LEVELS = [
  "open_water",
  "advanced_open_water",
  "rescue",
] as const satisfies readonly CertificationLevel[];

/** A level a site or trip is allowed to demand — see the list above. */
export type RequirableCertificationLevel = (typeof REQUIRABLE_CERTIFICATION_LEVELS)[number];

/** A level's place on the ladder, for ordering rather than comparison. Open Water is 1. */
export function certificationRank(level: CertificationLevel): number {
  return CERTIFICATION_LEVELS.indexOf(level) + 1;
}

export function highestCertificationLevel(
  levels: readonly (CertificationLevel | null | undefined)[],
): CertificationLevel | undefined {
  return CERTIFICATION_LEVELS.findLast((level) => levels.includes(level));
}

/** The stricter of two levels; null means "no level demanded" and never wins. */
export function higherCertificationLevel(
  a: CertificationLevel | null | undefined,
  b: CertificationLevel | null | undefined,
): CertificationLevel | null {
  if (!a) return b ?? null;
  if (!b) return a;
  // mutation-ok: two equal places are the same level, so either side is the answer
  return CERTIFICATION_LEVELS.indexOf(a) >= CERTIFICATION_LEVELS.indexOf(b) ? a : b;
}
