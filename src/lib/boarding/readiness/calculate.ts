import type {
  Certification,
  NitroxCertification,
  PaymentStatus,
  SpecialtyCertification,
  TripRequirement,
} from "@/db/schema";
import { findingsStatus } from "@/lib/boarding/findings";
import { isDiver, isHeldToMedical, type ParticipantType } from "@/lib/bookings/participant-types";
import { checkMinimumAge } from "@/lib/people/age";
import { guardianSignatureMissing } from "@/lib/people/guardian";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  COURSE_FORMS_BLOCK_BOARDING,
  type CourseFormSignature,
  courseFormGaps,
  type RequiredCourseForm,
} from "@/lib/training/course-forms";
import {
  markedTrainingRequirement,
  type TrainingDiveCourse,
  type TrainingDiveReach,
} from "@/lib/training/training-mark";
import { NO_REQUIREMENT } from "@/lib/waivers/requirement";
import { waiverStanding } from "@/lib/waivers/waiver-records-standing";
import type { ReleaseLapse, WaiverStateFields } from "@/lib/waivers/waivers";
import type { CertificationInTraining, ReadinessBlocker, ReadinessResult } from "./blockers";
import type { SiteCertRequirement } from "./requirements";
import { standing } from "./standing";

/**
 * Payment states that clear the payment gate, `partly_refunded` like `deposit_paid` (a goodwill part-refund
 * is common). `paidOnlyExtras` overrides both: the gate asks whether money was paid toward the fare.
 */
const PAYMENT_CLEARED: ReadonlySet<PaymentStatus> = new Set<PaymentStatus>([
  "deposit_paid",
  "paid",
  "partly_refunded",
  "waived",
]);

/** A payment gate on a departure with no price is one nobody can clear. Why: `docs/engineering/code-notes/lib-boarding-readiness.md`, "paymentGateIsUnclearable". */
export function paymentGateIsUnclearable(
  requiresPayment: boolean,
  priceCents: number | null,
): boolean {
  // `<= 0` too: `checkoutCharge` refuses a zero price by the same test.
  return requiresPayment && (priceCents === null || priceCents <= 0);
}

export type ReadinessInput = {
  requirement: TripRequirement | null;
  /** The primary dive site's inherent gate, composed with the trip's own. */
  siteRequirement?: SiteCertRequirement | null;
  waiver: WaiverStateFields | null;
  /** A lapsed release here (no `waiver` given): renames `waiver_not_sent` to `waiver_lapsed` or `waiver_runs_out`. */
  releaseLapse?: ReleaseLapse | null;
  certifications: readonly Certification[];
  /** Courses finishing before the trip that certify a level; soften "not certified" to in-training, never clear. */
  certificationsInTraining?: readonly CertificationInTraining[];
  /** Certifying course sessions already ended; only name the fix on a blocker that stands. */
  coursesEnded?: readonly (CertificationInTraining & { tripId: string })[];
  /** The diver's standing "I'm not certified yet"; never evidence or clearance, only names why (`noCertificationStands`). */
  noCertificationDeclared?: boolean;
  specialtyCertifications?: readonly SpecialtyCertification[];
  nitroxCertifications?: readonly NitroxCertification[];
  /** The booking's current payment state; absent is treated as unpaid. */
  paymentStatus?: PaymentStatus | null;
  paidOnlyExtras?: boolean;
  /**
   * Attached to an existing person on less than proof and not staff-confirmed (H-20260724-one-person-per-email);
   * fails closed so a seat cannot board on borrowed evidence. Raised only by the counter's name-match prompt
   * (`nameMatchLeavesIdentityInDoubt`); another diver on a shared address gets a record of their own.
   */
  identityUnconfirmed?: boolean;
  /**
   * The course minimum age (H-20260724-certification-levels-agency-rules); checked here as well as at booking
   * because dates of birth often arrive after booking. Fails open with no date or minimum.
   */
  courseMinimumAge?: number | null;
  dateOfBirth?: CalendarDate | null;
  /** The booker said this diver is under 18; read only by the guardian rule, where no birth date is on file. */
  minorDeclared?: boolean;
  /** The shop-local calendar date the course runs, which is when age is measured. */
  courseDate?: CalendarDate | null;
  /** The shop's zone, required: it fixes the day the guardian rule measures age on, near midnight birthdays included. */
  timezone: string;
  /**
   * ADR 20261007-participant-types. Snorkelers and riders are held to waiver (H-20260730-jurisdiction-waiver-text-medical,
   * H-20260724-current-typed-name-explicit), payment, identity and minimum age; snorkelers to medical, riders never
   * (H-20261009-rider-snorkeler-medical). No certification, specialty or nitrox gate, as at the sale.
   */
  participantType: ParticipantType;
  /**
   * The departure states this non-diver seat as free (`rider_price_cents = 0`): no payment to ask.
   * Narrower than "unpriced", which must never clear the gate (`paymentGateIsUnclearable`).
   */
  statedFree?: boolean;
  /** The course's required forms and signatures on file (ADR 20261008-course-forms). */
  courseForms?: {
    shopId: string;
    bookingId: string;
    personId: string;
    required: readonly RequiredCourseForm[];
    signatures: readonly CourseFormSignature[];
    /** The shop's zone, required: minority is measured on the signing day. */
    timezone: string;
  };
  /** The seat's training mark no longer stands (`trainingMarkProblem`). */
  trainingMarkInvalid?: boolean;
  /** A release this person signed failed its seal check and no clean signature replaced it (`personSealFailed`). */
  waiverSealFailed?: boolean;
  /** Training mark stands with the instructor aboard: a site's level may lower to the course minimum; the trip's own gates stand. */
  trainingDive?: TrainingDiveCourse | null;
  /** How far `trainingDive` lowers: `site` (one dive, one site; the default) or `default` (charter of two or more). */
  trainingDiveReach?: TrainingDiveReach;
  now?: Date;
};

/** A safety surface must never treat a failed readiness lookup as a pass. */
export function unavailableReadiness(): ReadinessResult {
  return {
    status: "blocked",
    blockers: [{ code: "readiness_unavailable" }],
  };
}

/**
 * The shared safety boundary. Every unknown or non-ready input becomes a
 * human-readable blocker; only explicit evidence can produce `ready`.
 */
export function calculateReadiness(input: ReadinessInput): ReadinessResult {
  // mutation-ok: a Date is always truthy, so ?? and || pick the same side
  const now = input.now ?? nowDate();
  const blockers: ReadinessBlocker[] = [];

  // Ahead of the trip's requirements, configured or not: unconfirmed identity never boards on another
  // person's evidence (H-20260724-one-person-per-email).
  if (input.identityUnconfirmed) {
    blockers.push({ code: "identity_unconfirmed" });
  }

  // Also ahead of requirements: under-age is measured on the course day, as at booking.
  // Only the course's diver is asked its age and forms.
  const student = isDiver(input.participantType);
  if (input.courseDate && student) {
    const age = checkMinimumAge(input.dateOfBirth, input.courseMinimumAge, input.courseDate);
    if (age.status === "under") {
      blockers.push({
        code: "under_minimum_age",
        params: { age: age.age, minimumAge: age.minimumAge },
      });
    }
  }

  const rawState = waiverStanding(input.waiver);
  // A rider is never held on a medical (H-20261009-rider-snorkeler-medical); the caller hands in the
  // release `effectiveReleaseForRiderSeat` chose. A snorkeler keeps the dive medical.
  const state =
    !isHeldToMedical(input.participantType) &&
    (rawState === "medical_review" || rawState === "medical_not_cleared")
      ? "signed"
      : rawState;

  // A medical answer holds the diver on every trip, configured or not (H-20261006-medical-holds-every-departure);
  // a clean release after a refusal is handed in instead (H-20261007-after-physician-says-no).
  if (state === "medical_review") {
    blockers.push({ code: "medical_review" });
  }
  // Same block as review; only the word changes, "the doctor said no".
  if (state === "medical_not_cleared") {
    blockers.push({ code: "medical_not_cleared" });
  }

  // A failed seal means the signature and medical answers cannot be relied on: holds on every departure.
  // A never-sealed release (`null`) is unchanged.
  if (input.waiver?.integrityValid === false || input.waiverSealFailed === true) {
    blockers.push({ code: "waiver_seal_failed" });
  }

  if (!input.requirement) {
    blockers.push({ code: "requirements_not_configured" });
    return { status: "blocked", blockers };
  }

  // The release's own blockers follow the departure's setting.
  if (input.requirement.requiresWaiver) {
    if (state === "none") {
      blockers.push({
        code:
          input.releaseLapse === "before_trip"
            ? "waiver_runs_out"
            : input.releaseLapse
              ? "waiver_lapsed"
              : "waiver_not_sent",
      });
    }
    if (state === "awaiting_signature") {
      blockers.push({ code: "waiver_pending" });
    }
    // A minor signed alone (ADR 20260907-guardian-co-signature): only over a signed record, age measured
    // on the signing day in the shop's zone.
    if (
      input.waiver &&
      state === "signed" &&
      guardianSignatureMissing(input.waiver, {
        dateOfBirth: input.dateOfBirth,
        minorDeclared: input.minorDeclared ?? false,
        timezone: input.timezone,
      })
    ) {
      blockers.push({ code: "guardian_signature_missing" });
    }
  }

  // One blocker per unsigned course form, independent of the waiver setting (ADR 20261008-course-forms);
  // a medical-screening form blocks whatever the switch says.
  if (input.courseForms && student) {
    for (const { form, gap, ageUnknown } of courseFormGaps({
      ...input.courseForms,
      signer: {
        dateOfBirth: input.dateOfBirth,
        minorDeclared: input.minorDeclared ?? false,
        timezone: input.courseForms.timezone,
      },
    })) {
      if (!COURSE_FORMS_BLOCK_BOARDING && !form.medicalScreening) continue;
      blockers.push({
        code: gap === "guardian_missing" ? "course_form_guardian_missing" : "course_form_unsigned",
        params:
          ageUnknown && form.maxAgeYears !== undefined
            ? { formTitle: form.title, formMaxAge: form.maxAgeYears }
            : { formTitle: form.title },
      });
    }
  }

  // Until staff fix the mark, nobody knows which forms this seat owes.
  if (input.trainingMarkInvalid) blockers.push({ code: "training_mark_invalid" });

  // A site-level training exception never erases a trip requirement (`trainingDiveSiteRequirement`);
  // the training context must already have passed its own gates. Non-divers have no cert gate.
  const effective = isDiver(input.participantType)
    ? markedTrainingRequirement(
        input.requirement,
        input.siteRequirement,
        input.trainingDive,
        // mutation-ok: the reach is the word site or default, never falsy, so ?? and || agree
        input.trainingDiveReach ?? "site",
      )
    : NO_REQUIREMENT;

  blockers.push(
    ...standing(
      effective,
      {
        certifications: input.certifications,
        specialtyCertifications: input.specialtyCertifications ?? [],
        nitroxCertifications: input.nitroxCertifications ?? [],
        certificationsInTraining: input.certificationsInTraining,
        noCertificationDeclared: input.noCertificationDeclared,
        coursesEnded: input.coursesEnded,
        now,
      },
      "verified",
    ),
  );

  if (input.requirement.requiresPayment && !(input.statedFree && !isDiver(input.participantType))) {
    // mutation-ok: a payment status is a non-empty word, so ?? and || agree
    const status = input.paymentStatus ?? "unpaid";
    if (!PAYMENT_CLEARED.has(status) || input.paidOnlyExtras) {
      blockers.push({ code: status === "refunded" ? "payment_refunded" : "payment_due" });
    }
  }
  // Through the strictness table (`src/lib/boarding/findings.ts`), which fails closed.
  return { status: findingsStatus(blockers), blockers };
}
