import type { DiveSpecialty } from "@/db/schema";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";

export type ReadinessBlockerCode =
  | "requirements_not_configured"
  | "identity_unconfirmed"
  | "waiver_not_sent"
  /**
   * A release the diver signed here has lapsed (its year, a physician's
   * evaluation's year, or the shop's terms changed) and no fresh link is out.
   * Blocks exactly as `waiver_not_sent` does; the fix is the diver signing again.
   */
  | "waiver_lapsed"
  /**
   * A release that still stands today but runs out before the trip ends
   * (`waiverClockInstant`). Blocks as `waiver_lapsed` does, and
   * the fix is the same, the diver signing again now; the word differs because
   * "lapsed" would be untrue of a release valid today.
   */
  | "waiver_runs_out"
  | "waiver_pending"
  | "medical_review"
  | "medical_not_cleared"
  /**
   * The release on file no longer matches the seal it was signed under: the
   * nightly check wrote `integrity_valid = false`. A medical
   * "yes" changed to "no" after signing still reads as a clean signature, so
   * the verdict is what holds the diver. The fix is staff investigating, then
   * the diver signing again; nobody aboard can clear it.
   */
  | "waiver_seal_failed"
  /** A minor signed alone; a parent or guardian has not (ADR 20260907-guardian-co-signature). */
  | "guardian_signature_missing"
  /**
   * A form the course asks every student to sign is unsigned for this
   * enrollment — one blocker per form, carrying its title (ADR
   * 20261008-course-forms). Raised while `COURSE_FORMS_BLOCK_BOARDING`, and for a form marked
   * medical screening whatever the switch says.
   */
  | "course_form_unsigned"
  /**
   * The student signed a course form while a minor and no parent or guardian
   * signed beside them — often a date of birth that reached the shop after the
   * signature. The fix is the guardian's signature, not the student's again.
   */
  | "course_form_guardian_missing"
  /**
   * Staff marked this seat as a training dive for a course seat, and the mark
   * no longer stands: the enrollment was canceled, held, moved off a course or
   * ends before this departure. Raised until a staffer clears or
   * replaces the mark, never read as "no mark": a stale mark must not relax
   * boarding in silence.
   */
  | "training_mark_invalid"
  | "certification_missing"
  | "certification_pending"
  | "certification_self_declared"
  | "certification_insufficient"
  /**
   * No card at the trip's level yet, but the diver is booked on a course that
   * certifies them to it and finishes before this trip. Still a blocker: the
   * diver boards on the card the instructor issues, never on the enrollment.
   */
  | "certification_in_training"
  /**
   * The diver said, on their own link, that they hold no card yet. Still a blocker, never a
   * refusal: the sale stays open
   * (`decideTripAdmission`), and the shop gets in touch before the day about a
   * Discover Scuba or the course. Its own code so Today and the roster say
   * "Says not certified yet" rather than "No certification on file", which
   * reads as paperwork the diver forgot.
   */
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

/**
 * The data a translated message needs to fill in its placeholders. Which
 * fields are set depends on `code` — `src/app` looks the code up in a message
 * bundle and interpolates whichever of these the chosen template calls for.
 */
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
  /**
   * Beside a course form asked only because the shop holds no date of birth:
   * the age the form is bounded at, so the line names the birthday as the fix
   * (dive-domain review H6).
   */
  formMaxAge?: number;
  /**
   * The course session that should have certified this level and has ended
   * without a card, beside a certification blocker the card
   * would clear. Staff surfaces point at that session's roster with it.
   */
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
  // The same family as the hold it settles: it is still the release that is not
  // usable, and folding it in keeps a diver from appearing under two headings
  // for one fact.
  medical_not_cleared: "waiver",
  // The release itself is what cannot be relied on.
  waiver_seal_failed: "waiver",
  // The release is what is not usable: a minor's signature with no guardian's
  // beside it is not a signed release, and the fix is the waiver's own (a
  // fresh link that asks for both).
  guardian_signature_missing: "waiver",
  // Paperwork the student signs, in the same family as the release: the sign
  // step on the diver's own page is where both are answered.
  course_form_unsigned: "waiver",
  course_form_guardian_missing: "waiver",
  // The desk's own record is what is wrong, like a held identity: staff fix
  // it on the Trip page, and the student has nothing to do.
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
  // "setup", not "certification": age is not a card the diver holds, and it is
  // entirely shop-side work. Filing it here also collapses it into the single
  // generic setup line on the diver's own checklist, which is what keeps the
  // public confirmation panel from disclosing that a given email belongs to
  // someone under a course's minimum age.
  under_minimum_age: "setup",
  payment_due: "payment",
  payment_refunded: "payment",
};

/**
 * **What a blocker aboard a boat is asking of the crew.**
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-readiness.md`, "AboardBlockerKind".
 */
export type AboardBlockerKind = "medical" | "unknown" | "certification" | "payment";

const ABOARD_KIND: Record<ReadinessBlockerCode, AboardBlockerKind> = {
  medical_review: "medical",
  // `medical`, emphatically: at the rail a refused evaluation is the *most*
  // conclusive version of the hold, and the one thing nobody aboard may waive.
  medical_not_cleared: "medical",

  waiver_not_sent: "unknown",
  // A lapsed release is no current medical declaration either.
  waiver_lapsed: "unknown",
  waiver_runs_out: "unknown",
  waiver_pending: "unknown",
  // What the release says is not what the diver signed: no medical declaration
  // the boat can rely on, and nobody aboard can restore it.
  waiver_seal_failed: "unknown",
  // A minor's release with no guardian on it is not a release the shop can
  // rely on: as `unknown` as an unsigned one, and nobody aboard can supply
  // the missing signature.
  guardian_signature_missing: "unknown",
  // A form the course asked for and nobody signed: nothing on file, and
  // nobody aboard can sign it for them.
  course_form_unsigned: "unknown",
  course_form_guardian_missing: "unknown",
  // Which course's forms this seat owes is not known, so neither is whether
  // they are signed.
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
  // An agency hard stop about the diver, the same shape as a card that does not
  // reach the site's depth — not the shop-side "setup" it is filed under in
  // `BLOCKER_CATEGORY`, which is scoped to keeping age off the *public*
  // confirmation panel.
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

/**
 * The two states a booking can be in, and the only two. Named so every surface
 * that renders one can key off the same type — the words and tone come from
 * `src/i18n/readiness-labels.ts` (`readinessStatusText`/`readinessStatusTone`),
 * never from the surface itself.
 */
export type ReadinessStatus = "ready" | "blocked";

export type ReadinessResult = {
  status: ReadinessStatus;
  blockers: ReadinessBlocker[];
};

/**
 * **A card a booked course will issue.** The level the course certifies and
 * when its session ends. A course that already ended without a card being
 * issued is no longer "in training": the diver either did not finish, or the
 * instructor still has a tap to make, and both deserve the serious line.
 */
export type CertificationInTraining = {
  level: CertificationLevel;
  finishesAt: Date;
};
