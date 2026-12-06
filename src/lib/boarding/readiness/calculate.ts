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
import { type ReleaseLapse, type WaiverStateFields, waiverStanding } from "@/lib/waivers/waivers";
import type { CertificationInTraining, ReadinessBlocker, ReadinessResult } from "./blockers";
import type { SiteCertRequirement } from "./requirements";
import { standing } from "./standing";

/**
 * Payment states that clear the "ready to board" payment gate.
 *
 * `partly_refunded` is in here for the same reason `deposit_paid` is: the
 * shop is holding real money against this seat. A goodwill part-refund —
 * weather cut the boat short, half the dives done, half the money back — is
 * the commonest partial there is, and leaving it out would have made every
 * diver it was granted to unboardable at the next roll call.
 * The gate asks whether money was collected, never whether the sum is tidy.
 */
const PAYMENT_CLEARED: ReadonlySet<PaymentStatus> = new Set<PaymentStatus>([
  "deposit_paid",
  "paid",
  "partly_refunded",
  "waived",
]);

/**
 * **A payment gate on a departure with no price is a gate nobody can clear.**
 *
 * Why, at length: `docs/engineering/code-notes/lib-boarding-readiness.md`, "paymentGateIsUnclearable".
 */
export function paymentGateIsUnclearable(
  requiresPayment: boolean,
  priceCents: number | null,
): boolean {
  // `<= 0` as well as null: `checkoutCharge` refuses a zero price by the same
  // test, so a departure priced at nothing gates exactly as hard as an unpriced
  // one.
  return requiresPayment && (priceCents === null || priceCents <= 0);
}

export type ReadinessInput = {
  requirement: TripRequirement | null;
  /** The primary dive site's inherent gate, composed with the trip's own. */
  siteRequirement?: SiteCertRequirement | null;
  waiver: WaiverStateFields | null;
  /**
   * With no `waiver` handed in: the diver signed a release here that has since
   * lapsed (`releaseLapseForBooking`). Changes the blocker's name from
   * `waiver_not_sent` to `waiver_lapsed` (aged out already) or
   * `waiver_runs_out` (runs out before the trip), never whether there is one.
   */
  releaseLapse?: ReleaseLapse | null;
  certifications: readonly Certification[];
  /**
   * Courses this diver is booked on that certify a level and finish before
   * this trip starts (`src/db/training/certifications-in-training.ts` does the
   * filtering by trip). Never evidence: they turn a "not certified" blocker
   * into the softer `certification_in_training`, and nothing here clears.
   */
  certificationsInTraining?: readonly CertificationInTraining[];
  /**
   * Course sessions this diver sat that certify a level and have **already
   * ended** before this trip (`courseEndedBefore`, src/lib/training/in-training.ts).
   * Never evidence: they only name, on a blocker that stands anyway, the
   * session whose result is the fix.
   */
  coursesEnded?: readonly (CertificationInTraining & { tripId: string })[];
  /**
   * The diver's own standing "I'm not certified yet" (`people.
   * no_certification_declared_at`, not cleared by staff). Never evidence and
   * never a clearance: it only names *why* a level gate is unmet, below every
   * card the shop holds. See `noCertificationStands`.
   */
  noCertificationDeclared?: boolean;
  specialtyCertifications?: readonly SpecialtyCertification[];
  nitroxCertifications?: readonly NitroxCertification[];
  /** The booking's current payment state; absent is treated as unpaid. */
  paymentStatus?: PaymentStatus | null;
  /**
   * The booking attached itself to an existing person on something short of
   * proof and has not been staff-confirmed (H-20260724-one-person-per-email). Fails closed until staff
   * confirm it is the same human, so a seat can't board on borrowed evidence.
   *
   * **One door raises it**: the counter's name-match prompt handed over a
   * person id on a tap, where either the typed name disagrees with the one on
   * file or a second diver in the shop answers to that exact name
   * (`nameMatchLeavesIdentityInDoubt`, `src/db/bookings/bookings/`). A
   * different name on an address another diver holds no longer raises it:
   * that is another diver on a shared inbox, who gets a record of their own.
   */
  identityUnconfirmed?: boolean;
  /**
   * The course's stated minimum age and the diver's date of birth, if the shop
   * has one on file (H-20260724-certification-levels-agency-rules). Checked here as well as at booking, because a
   * booking-time-only gate is inert for every diver whose date was recorded
   * *after* they booked — which, since nothing collected dates before this
   * shipped, is nearly all of them. Fails open: no date, no minimum, no
   * blocker.
   */
  courseMinimumAge?: number | null;
  dateOfBirth?: CalendarDate | null;
  /**
   * The seat's booker said this diver is under 18
   * (`bookings.minor_declared_at`). Read only by the guardian co-signature
   * rule, and only where no date of birth is on file; never by the minimum-age
   * gate, which needs an age, not a yes.
   */
  minorDeclared?: boolean;
  /** The shop-local calendar date the course runs, which is when age is measured. */
  courseDate?: CalendarDate | null;
  /**
   * The shop's zone, which turns the instant a release was signed into the
   * calendar day the guardian rule measures the diver's age on
   * (`src/lib/people/guardian.ts`). Required: a guessed zone moves that day near
   * midnight, and the guess decides whether a diver signing on the eve of
   * their 18th birthday needs a guardian. The one production caller
   * (`src/db/boarding/readiness/`) passes the shop's own.
   */
  timezone: string;
  /**
   * What this person is doing on the boat (ADR 20261007-participant-types).
   * Absent is a diver.
   *
   * A snorkeler or a rider is held to the trip's **waiver** (H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit) and a
   * snorkeler to its medical too; a rider is never held on a medical referral
   * or refusal (H-20261009-rider-snorkeler-medical, `isHeldToMedical`). Both are held to its **payment**
   * gate, and to the identity and minimum-age checks, which are about the
   * person rather than the dive. They are held to
   * **no** certification, specialty or nitrox requirement: there is no dive for
   * a card to qualify, and the trip's or a site's gate composes to nothing for
   * them, exactly as `decideTripAdmission` composes it at the sale.
   */
  participantType?: ParticipantType;
  /**
   * The departure states this seat's kind as free (a rider at no charge,
   * `trips.rider_price_cents = 0`). Only ever set for a seat that is not a
   * diver's, by the one production caller (`src/db/boarding/readiness/`).
   *
   * A payment gate then has nothing to ask of this seat. Deliberately narrower
   * than "unpriced": `paymentGateIsUnclearable` explains why a price the shop
   * forgot must never clear the gate, and a price the shop *stated* as nothing
   * is the opposite case — a human decided.
   */
  statedFree?: boolean;
  /**
   * The forms this booking's course requires and every signature on file for
   * the booking (ADR 20261008-course-forms). Absent on a departure that is not
   * a course session, or on a course that asks for none.
   */
  courseForms?: {
    shopId: string;
    bookingId: string;
    personId: string;
    required: readonly RequiredCourseForm[];
    signatures: readonly CourseFormSignature[];
    /**
     * The shop's zone, required: whether a student was a minor is measured on
     * the day they signed, and a guessed zone moves that day near midnight.
     */
    timezone: string;
  };
  /**
   * The seat carries a training mark that no longer stands
   * (`trainingMarkProblem`). A mark that stands arrives as
   * `courseForms` above instead, keyed on the enrollment's booking.
   */
  trainingMarkInvalid?: boolean;
  /**
   * Any release this person signed at the shop failed its seal check and no
   * clean signature since has replaced it (`personSealFailed`, attacker review B1), whichever
   * release this seat reads.
   */
  waiverSealFailed?: boolean;
  /**
   * The seat's training mark stands and the course's instructor is aboard
   * for it (`trainingDiveLevel`): a site's level may be lowered
   * to the course's minimum where the course certifies it. The departure's
   * own level, specialty, and nitrox requirements always stand.
   */
  trainingDive?: TrainingDiveCourse | null;
  /**
   * How far `trainingDive` lowers (`trainingDiveReach`): `site`
   * on one dive at one site, `default` on a charter of two or more dives,
   * where only a default level nobody chose is lowered. `site` when omitted.
   */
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

  // Evaluated ahead of — and independently of — the trip's own requirements: a
  // booking that attached itself to an existing person on something short of
  // proof must never board on that person's certs/waiver until staff confirm it
  // is the same human (H-20260724-one-person-per-email), even on a trip whose requirements aren't
  // configured yet.
  if (input.identityUnconfirmed) {
    blockers.push({ code: "identity_unconfirmed" });
  }

  // Also ahead of the trip's requirements, and for the same reason: an
  // under-age student is under-age whether or not anyone has configured the
  // trip's cert gates yet. Measured on the day the course runs, matching the
  // booking gate (src/db/bookings/bookings/).
  // A course's student is its diver: a snorkeler or a rider beside them is
  // asked neither the course's age nor its forms.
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
  // A rider is never held on a medical (H-20261009-rider-snorkeler-medical): a release a
  // referral parked or a physician refused is still the release they signed,
  // and the caller hands in the one `effectiveReleaseForRiderSeat` chose, which
  // has already been checked for currency. A snorkeler keeps the dive medical.
  const state =
    !isHeldToMedical(input.participantType) &&
    (rawState === "medical_review" || rawState === "medical_not_cleared")
      ? "signed"
      : rawState;

  // A medical answer is a fact about the diver, not about the departure
  // (H-20261006-medical-holds-every-departure): a referral nobody has cleared, or a physician's "no",
  // holds the diver on every trip, including one whose requirements leave the
  // release off, and — like the two checks above — one whose requirements
  // nobody has configured yet. A clean release signed after a refusal is the
  // record handed in here instead (H-20261007-after-physician-says-no), so it reads "signed" and raises
  // neither.
  if (state === "medical_review") {
    blockers.push({ code: "medical_review" });
  }
  // The block is identical — a refused evaluation lifts nothing — and only
  // the word changes, so the crew reads "the doctor said no" rather than
  // "still waiting on the doctor".
  if (state === "medical_not_cleared") {
    blockers.push({ code: "medical_not_cleared" });
  }

  // A release whose seal failed its last check was changed
  // after the diver signed it, so neither its signature nor its medical
  // answers can be relied on. Like the medical hold above it holds on every
  // departure, the ones that ask no waiver and the ones nobody configured,
  // because the seal covers the medical answers. A never-sealed release
  // (`null`) is unchanged: the verdict, not its absence, is the signal.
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
    // A signed release a minor gave alone (ADR 20260907-guardian-co-signature).
    // Only ever raised over a record that *is* signed: an unsigned or held
    // release already has its own line above, and a second one here
    // would tell the crew two things about one fact. Measured on the day the
    // diver signed, in the shop's own zone — never on today's date.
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

  // The course's own forms, one blocker per form still unsigned for this
  // enrollment. Independent of the departure's waiver setting: a course that
  // lists a form has said, on its own, that every student signs it. Behind one
  // switch until the owner rules on block-or-warn (ADR 20261008-course-forms);
  // a form marked medical screening blocks whatever the switch says.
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

  // A training mark that stopped being true. Whatever the course-forms switch
  // says: until staff fix the mark, nobody knows which forms this seat owes.
  if (input.trainingMarkInvalid) blockers.push({ code: "training_mark_invalid" });

  // A site-level training exception cannot erase a requirement the trip set
  // (`trainingDiveSiteRequirement`, the same fold the sale makes);
  // a default level nobody chose counts as the site's (`tripAndSiteSides`,
  // issue #3872). A supplied training context must already have passed its own
  // safety gates.
  // On a charter of two or more dives, only the default is lowered
  // (`trainingDiveReach`).
  // Riders and snorkelers have no dive for a certification to qualify.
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
    if (!PAYMENT_CLEARED.has(status)) {
      blockers.push({ code: status === "refunded" ? "payment_refunded" : "payment_due" });
    }
  }
  // By the strictness table (`src/lib/boarding/findings.ts`), which fails closed. Every
  // code `blockers` can hold is tabled "blocks", so this is `blockers.length`
  // spelled through the one place strictness is recorded.
  return { status: findingsStatus(blockers), blockers };
}
