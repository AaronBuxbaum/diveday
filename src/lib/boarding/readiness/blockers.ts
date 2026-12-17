import type { DiveSpecialty } from "@/db/schema";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";

export type ReadinessBlockerCode =
  | "requirements_not_configured"
  | "identity_unconfirmed"
  | "waiver_not_sent"
  /** A signed release lapsed (year, evaluation, or terms changed) with no fresh link out; the diver signs again. */
  | "waiver_lapsed"
  /** Valid today but runs out before the trip ends (`waiverClockInstant`); blocks like `waiver_lapsed`. */
  | "waiver_runs_out"
  | "waiver_pending"
  | "medical_review"
  | "medical_not_cleared"
  /** The nightly seal check failed: a changed medical answer still looks signed. Staff investigate; nobody aboard clears it. */
  | "waiver_seal_failed"
  /** A minor signed alone; a parent or guardian has not (ADR 20260907-guardian-co-signature). */
  | "guardian_signature_missing"
  /** One per unsigned course form (ADR 20261008-course-forms), while the switch blocks, and always for medical screening. */
  | "course_form_unsigned"
  /** Signed as a minor with no guardian beside them; the fix is the guardian's signature. */
  | "course_form_guardian_missing"
  /** A training mark that no longer stands; raised until staff clear it, never read as "no mark". */
  | "training_mark_invalid"
  | "certification_missing"
  | "certification_pending"
  | "certification_self_declared"
  | "certification_insufficient"
  /** Booked on a course that certifies the level first; boards on the issued card, never the enrollment. */
  | "certification_in_training"
  /** The diver said they hold no card yet: a blocker, not a refusal (`decideTripAdmission` stays open). */
  | "certification_not_yet"
  | "specialty_missing"
  | "specialty_pending"
  | "specialty_import_unconfirmed"
  | "nitrox_missing"
  | "nitrox_pending"
  | "nitrox_self_declared"
  | "under_minimum_age"
  | "payment_due"
  | "payment_refunded"
  | "readiness_unavailable";

/** Placeholder data for a blocker's translated message; which fields are set depends on `code`. */
export type ReadinessBlockerParams = {
  requiredLevel?: CertificationLevel;
  /** The highest usable recorded rung beside `certification_insufficient`; see heldUnverified. */
  heldLevel?: CertificationLevel;
  /** The recorded lower card is awaiting verification, never boarding evidence. */
  heldUnverified?: boolean;
  specialty?: DiveSpecialty;
  age?: number;
  minimumAge?: number;
  /** The shop's own title for an unsigned course form — the shop's words, not DiveDay's. */
  formTitle?: string;
  /** The age a form is bounded at when no birth date is held, so the line names the birthday as the fix. */
  formMaxAge?: number;
  /** The ended course session that should have certified this level. */
  endedCourseTripId?: string;
};

export type ReadinessBlocker = { code: ReadinessBlockerCode; params?: ReadinessBlockerParams };

/** The requirement family a blocker belongs to, shared by every readiness view. */
export type BlockerCategory = "waiver" | "certification" | "payment" | "setup";

export const BLOCKER_CATEGORY: Record<ReadinessBlockerCode, BlockerCategory> = {
  requirements_not_configured: "setup",
  readiness_unavailable: "setup",
  identity_unconfirmed: "setup",
  waiver_not_sent: "waiver",
  waiver_lapsed: "waiver",
  waiver_runs_out: "waiver",
  waiver_pending: "waiver",
  medical_review: "waiver",
  // Same family as the hold it settles.
  medical_not_cleared: "waiver",
  waiver_seal_failed: "waiver",
  // A minor's signature alone is not a signed release.
  guardian_signature_missing: "waiver",
  course_form_unsigned: "waiver",
  course_form_guardian_missing: "waiver",
  training_mark_invalid: "setup",
  certification_missing: "certification",
  certification_pending: "certification",
  certification_self_declared: "certification",
  certification_insufficient: "certification",
  certification_in_training: "certification",
  certification_not_yet: "certification",
  specialty_missing: "certification",
  specialty_pending: "certification",
  specialty_import_unconfirmed: "certification",
  nitrox_missing: "certification",
  nitrox_pending: "certification",
  nitrox_self_declared: "certification",
  // "setup": collapses to the generic line, so the public panel never discloses a minor's email.
  under_minimum_age: "setup",
  payment_due: "payment",
  payment_refunded: "payment",
};

/** What a blocker aboard asks of the crew. Why: `docs/engineering/code-notes/lib-boarding-readiness.md`, "AboardBlockerKind". */
export type AboardBlockerKind = "medical" | "unknown" | "certification" | "payment";

const ABOARD_KIND: Record<ReadinessBlockerCode, AboardBlockerKind> = {
  medical_review: "medical",
  // The one thing nobody aboard may waive.
  medical_not_cleared: "medical",

  waiver_not_sent: "unknown",
  // A lapsed release is no current medical declaration either.
  waiver_lapsed: "unknown",
  waiver_runs_out: "unknown",
  waiver_pending: "unknown",
  // No reliable medical declaration, and nobody aboard can restore it.
  waiver_seal_failed: "unknown",
  guardian_signature_missing: "unknown",
  course_form_unsigned: "unknown",
  course_form_guardian_missing: "unknown",
  training_mark_invalid: "unknown",
  identity_unconfirmed: "unknown",
  readiness_unavailable: "unknown",
  requirements_not_configured: "unknown",

  certification_missing: "certification",
  certification_pending: "certification",
  certification_self_declared: "certification",
  certification_insufficient: "certification",
  certification_in_training: "certification",
  certification_not_yet: "certification",
  specialty_missing: "certification",
  specialty_pending: "certification",
  specialty_import_unconfirmed: "certification",
  nitrox_missing: "certification",
  nitrox_pending: "certification",
  nitrox_self_declared: "certification",
  // An agency hard stop about the diver; `setup` above only keeps age off the public panel.
  under_minimum_age: "certification",

  payment_due: "payment",
  payment_refunded: "payment",
};

/** Worst first, so a group can be ordered and a single diver reduced to one. */
const ABOARD_KIND_ORDER: readonly AboardBlockerKind[] = [
  "medical",
  "unknown",
  "certification",
  "payment",
];

export function aboardBlockerKind(blockers: readonly ReadinessBlocker[]): AboardBlockerKind | null {
  const kinds = new Set(blockers.map((blocker) => ABOARD_KIND[blocker.code]));
  // mutation-ok: find gives undefined or a non-empty kind name, so ?? and || both turn undefined into null
  return ABOARD_KIND_ORDER.find((kind) => kinds.has(kind)) ?? null;
}

/** The two booking states; words and tone from `src/i18n/readiness-labels.ts`. */
export type ReadinessStatus = "ready" | "blocked";

export type ReadinessResult = {
  status: ReadinessStatus;
  blockers: ReadinessBlocker[];
};

/** A card a booked course will issue; an ended course without a card is no longer "in training". */
export type CertificationInTraining = {
  level: CertificationLevel;
  finishesAt: Date;
};
