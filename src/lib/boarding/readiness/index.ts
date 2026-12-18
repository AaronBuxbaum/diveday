/**
 * The five-rung certification ladder, and the set a trip may demand.
 *
 * Both live in `@/lib/certifications/certification-levels` and are re-exported
 * here. They moved because `src/i18n/readiness-labels.ts` needs
 * one value from this module and nothing else, and that single import was
 * dragging the waiver and medical copy into two public diver pages' first load.
 * Labels for these — and for `DiveSpecialty` below — live in the
 * message bundles, never here: this file states facts about ordering and gates,
 * `src/app` chooses words.
 */

export {
  type AboardBlockerKind,
  type BlockerCategory,
  READINESS_BLOCKERS,
  type ReadinessBlockerCode,
} from "@/lib/boarding/readiness-blocker-codes";
export type {
  CertificationLevel,
  RequirableCertificationLevel,
} from "@/lib/certifications/certification-levels";
export {
  certificationRank,
  higherCertificationLevel,
  REQUIRABLE_CERTIFICATION_LEVELS,
} from "@/lib/certifications/certification-levels";
export {
  aboardBlockerKind,
  type CertificationInTraining,
  type ReadinessBlocker,
  type ReadinessBlockerParams,
  type ReadinessResult,
  type ReadinessStatus,
} from "./blockers";
export {
  calculateReadiness,
  paymentGateIsUnclearable,
  type ReadinessInput,
  unavailableReadiness,
} from "./calculate";
export {
  type CardUnreviewRefusal,
  cardUndoRefusal,
  hasVerifiedCertificationAtLeast,
  isUnsightedSelfDeclaration,
  needsCardSighting,
  noCertificationStands,
  unreviewedCardState,
  validVerifiedCertification,
} from "./cards";
export {
  type CertRequirementSource,
  combineSiteRequirements,
  type SiteCertRequirement,
} from "./requirements";
export { holdsSpecialtyCard, levelStanding, type StandingEvidence, standing } from "./standing";
