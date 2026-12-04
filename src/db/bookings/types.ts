import type { ParticipantType } from "@/lib/bookings/participant-types";
import {
  refusalIsLevelOnly,
  type SelfDeclaration,
  type TripAdmissionRefusal,
} from "@/lib/bookings/trip-admission";
import type { CourseAdmissionRefusal } from "@/lib/training/course-admission";
import type { ReEntryAsk } from "@/lib/training/re-entry";
import type { DiveIntent } from "@/lib/trips/dive-intent";

/**
 * A booking names its diver one of two ways: a walk-in supplies a name (and,
 * usually, an email — deduped/created), or a returning diver is picked by
 * identity so the one person row — with its certs, waivers, rental fit, and
 * history — is reused instead of re-typed. "Enter once, reuse everywhere."
 *
 * Email is optional on the name path: a counter walk-in the crew can't wait
 * to ask for an address gets a fresh person row with no email on file, the
 * same as `createDiver` (src/features/people/divers/store.ts) already allows outside a booking —
 * `people.email` is nullable precisely for this (schema.ts). There is
 * nothing to dedup against without one, so a later booking with the same name
 * and still no email creates its own row rather than guessing an identity.
 */
export type BookingPerson =
  | {
      personId: string;
      /**
       * This person may not have been *picked* — the staffer tapped a name off
       * the counter's "is this the same diver?" prompt, whose candidates come
       * from `lower(full_name) = lower(typed) OR similarity() > 0.4`
       *.
       *
       * That prompt fires on genuinely different people, so a seat taken from
       * it must not silently inherit the matched diver's certifications,
       * sign-once waiver coverage and rental fit. It also fires on an exact
       * spelling, which is why this carries `typedName` rather than a bare
       * boolean: the flag is raised by the name test (`personNamesMatch`),
       * not by the tap. See {@link nameMatchLeavesIdentityInDoubt}.
       *
       * Raised (H-20260724-one-person-per-email), the diver is Blocked at the
       * rail until a staffer taps confirm identity, and no certification claim
       * is written under their name.
       *
       * Absent on every other identity booking, which is the point — a
       * returning diver picked out of the search by a staffer who went looking
       * for them is not a guess, and "enter once, reuse everywhere" has to keep
       * costing nothing.
       *
       * **Re-decided after the phone arm widened, and kept** (H-20260916-unconfirmed-identity-withhold-cost).
       * The search also matches a punctuated
       * or national-only number against the stored E.164, so a ten-digit
       * needle can reach a row in another country, and the search list is
       * longer than it was. The owner ruled that a seat picked from it still
       * lands released: choosing a row is a deliberate act, every row prints
       * the name, email and grouped phone to read before the tap, and a held
       * seat there would cost a tap on every ordinary search-and-seat. Holding
       * only phone-arm matches was considered and not taken. Do not add the
       * flag to the search door, and do not narrow the search, anchor the
       * phone match or raise the digit floor instead: each re-breaks the
       * pasted-number case. Pinned in `seat-diver.test.ts`.
       */
      fromNameMatch?: { typedName: string };
    }
  | {
      fullName: string;
      email?: string;
      phone?: string;
      freshPerson?: FreshPersonDetails;
      unnamedGuest?: boolean;
    };

/**
 * What a door knows about somebody it is seating for the first time, written
 * onto the new person row **in the booking's own transaction** — the dock's
 * emergency contact and date of birth (batch 4, D6), so a rider never exists
 * for a moment without them. Only ever written to a row this booking creates
 * with no email: a person matched or created by email goes through
 * `findOrCreatePerson` and keeps what that record says.
 */
export type FreshPersonDetails = {
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  /** `YYYY-MM-DD`, already checked by the caller. */
  dateOfBirth?: string;
};

/**
 * What the booker said about their own diving, as the booking path carries it.
 *
 * Wider than {@link SelfDeclaration}, which is only the part the *gate* reads.
 * "I'm not certified yet" is deliberately not in that half: it is recorded but
 * it never refuses a sale, because a diver must not be able to talk themselves
 * out of a seat a staffer could have cleared them for — the rule
 * `self-declared-cards.test.ts` has pinned since this answer existed.
 */
export type BookingDeclaration = SelfDeclaration & { noCertification?: boolean };

export type BookingRequest = {
  shopId: string;
  tripId: string;
  /** Explicit request context; no person identity is inferred. */
  dateRequestInterestId?: string;
  /**
   * Who is making this booking. `"public"` is the anonymous schedule form,
   * where the submitter supplies an email but never proves it is theirs, so
   * another name on a known address gets its own record (H-20260724-one-person-per-email).
   *
   * The minimum-age gate is skipped for `"public"` on purpose. Refusing there
   * would answer "is the holder of this address under N?" to anyone who can
   * guess an address, and the course minimums (10/12/15/18) let a few probes
   * bracket a real child's age — a disclosure about a minor, to an
   * unauthenticated caller. It is also unsound: the gate would judge the
   * submitter by a person record they may have no relationship to. Staff
   * bookings keep the gate; the readiness blocker catches an under-age seat
   * whichever door it came through.
   *
   * Required, not optional: an omission here is a silently re-opened oracle,
   * and there is no default that is right for both callers. Making it a type
   * error costs three call sites once.
   */
  actor: "staff" | "public";
  /**
   * What this diver said this dive is for, from the booking form's five choices
   * (ADR 20260904-reef-all-the-way-down, D12). Omitted is "not said".
   *
   * **A soft cue, never a promise or a pairing rule**: the crew reads a count
   * for the departure, nothing here gates a seat, and no surface names who
   * chose what.
   */
  diveIntent?: DiveIntent;
  /**
   * The one support a diver easing back asked for (D18). Omitted is "asked for
   * nothing", which is every booking that never saw the question. **Gates
   * nothing** — it is a line the crew answers.
   */
  reEntryAsk?: ReEntryAsk;
  /**
   * What this diver said about their own certification on the form, when the
   * form asked (ADR 20260820-attested-at-booking-verified-at-boarding). Read by
   * the admission gate for this decision and written to the record **only on a
   * completed booking**, so a refused submission leaves nothing behind on
   * anybody's row — which is what keeps an anonymous form from editing a
   * stranger's safety record by failing.
   */
  declared?: BookingDeclaration;
  /**
   * What to do when the trip's own certification gate is not satisfied.
   *
   * `"enforce"` (the default, and every caller that does not say otherwise)
   * refuses with `trip_prerequisite`. `"advise"` sells the seat and hands the
   * unmet requirement back on the success as `admissionAdvisory`.
   *
   * **Only the public booking form advises**, because only it asks each diver
   * what they hold and can warn them as they answer. The three callers that
   * keep the refusal are the ones with nowhere to put a warning and something
   * worse to lose by proceeding:
   *
   * - **Reschedule** moves a seat the diver already has. Silently landing them
   *   on a departure they cannot dive is a worse outcome than the refusal, and
   *   they did not ask for it — the picker on `/ready` offers qualifying trips,
   *   so this is a backstop rather than the first line.
   * - **Seat claims** run the gate for the claimant on a seat somebody else
   *   bought (ADR 20260804-seat-claim-links); there is no form and no answer.
   * - **Staff seating** is a person at a counter who can read the refusal and
   *   act on it, which is exactly the conversation the gate is for.
   */
  admissionGate?: "enforce" | "advise";
  /**
   * The partner slug whose link brought this diver, when one did
   * (`partnerReferralSlug`, src/lib/public-site/referrals.ts). Only the public booking form
   * ever supplies it: a staff counter booking is not a referral, and a
   * reschedule or a seat claim is a seat that already exists.
   *
   * Normalised again here rather than trusted, because it arrives from a
   * cookie. A value that does not slug is stored as null — the booking still
   * completes, credited to nobody. Nothing about the booking depends on it.
   */
  referralSource?: string | null;
  /**
   * **Whoever booked this seat said its diver is under 18** (the public party
   * form's "Under 18" box; H-20260730-minimum-age-gate-data). Stamped on the
   * seat as `minor_declared_at`, never on the person: the form is anonymous,
   * so it may only mark the seat it is creating. It gates nothing here (no age
   * oracle at the sale, H-20260724-minimum-age-gate-fail); the guardian co-signature rule reads it where
   * no date of birth is on file.
   */
  minorDeclared?: boolean;
  /**
   * The age typed beside "Under 18", whole years 0 to 17. Kept
   * only with `minorDeclared`; the crew's roster reads it where no date of
   * birth is on file. It informs and gates nothing.
   */
  declaredAge?: number;
  /**
   * What this person is doing on the boat (ADR 20261007-participant-types).
   * Omitted is a diver, which is every caller that predates the type and the
   * stricter reading: a diver is asked for more, never less.
   *
   * A snorkeler or a rider holds a seat against the boat's capacity like
   * anyone else, skips the certification gate (there is nothing to dive), is
   * never counted against the divers-only limit, and is refused outright on a
   * course session — a training dive is diving.
   */
  participantType?: ParticipantType;
} & BookingPerson;

/**
 * Every way a booking can be refused. Codes, never sentences — each surface
 * looks them up in its own message bundle.
 *
 * `trip_prerequisite` is the trip's *own* cert/specialty/nitrox gate (DOM-M6),
 * and carries structured detail because a staffer's next move depends on which
 * requirement failed and what the diver holds. It is a sibling of
 * `course_prerequisite`, not a replacement: that one is a course's admission
 * rule, this one is the boat's.
 */
export type BookingRefusal =
  | {
      ok: false;
      reason:
        | "trip_unavailable"
        | "trip_full"
        /**
         * The boat has room, but every seat this departure lets a diver take
         * is taken (`trips.diver_capacity`). A snorkeler or a rider would
         * still fit.
         */
        | "divers_full"
        /**
         * A snorkeler's or a rider's seat on a course session. A training dive
         * is diving; there is no seat on it for someone who is not.
         */
        | "participant_type_unavailable"
        | "already_booked"
        | CourseAdmissionRefusal
        | "person_not_found"
        | "date_request_offer_unavailable"
        | "date_request_departure_conflict"
        | "date_request_party_full";
    }
  | { ok: false; reason: "trip_prerequisite"; refusal: TripAdmissionRefusal };

/**
 * What the trip asks for that this diver's record does not yet answer, on a
 * booking that **went through anyway**.
 *
 * Not a refusal, and deliberately a different field from `BookingRefusal`'s
 * `refusal` so the two can never be confused at a call site: one means the seat
 * was not sold, this one means it was. The sale-time certification gate informs
 * (see `createBookingRecord`); readiness still decides boarding.
 */
export type BookingAdmissionAdvisory = TripAdmissionRefusal;

/**
 * **Whether this particular shortfall may be advised rather than refused.**
 *
 * Three conditions, and each one is load-bearing:
 *
 * 1. **The caller asked** (`admissionGate: "advise"`). Only the public booking
 *    form does; reschedule, seat claims and staff seating keep the stop.
 *
 * 2. **The shortfall rests on what this submitter just typed**, not on the
 *    shop's own record. H-20260803-booking-form-succeed-fail is a *Chosen* decision that kept the refusal and
 *    rejected "sell the seat and let readiness catch it" outright — but its own
 *    text draws this line: "the common refusal is a response to what this
 *    submitter just typed rather than a disclosure about somebody on file".
 *    A diver who leaves the select alone and is short on their *record* is
 *    H-20260803-booking-form-succeed-fail's case exactly — nothing was said to them as they filled the form,
 *    so a silent sale would charge a carded regular in full and hand them a
 *    refund conversation at the dock. They still get the refusal.
 *
 * 3. **The unmet requirement is the level.** A specialty or nitrox gate is not
 *    something a diver can assert on this form — there is no field for either —
 *    so it is the one arm of this gate nobody could ever talk past, and
 *    switching it off would buy nothing the warning can replace.
 *
 * What is left is precisely the case FU-20260820-the-sale-gate-bites-only-the-
 * honest was about: a diver who answered truthfully and short, told so as they
 * answered, and refused anyway while "Rather not say" and an inflated rung both
 * walked through.
 */
export function advisable(req: BookingRequest, refusal: TripAdmissionRefusal): boolean {
  return (
    req.admissionGate === "advise" && Boolean(req.declared?.level) && refusalIsLevelOnly(refusal)
  );
}

export type BookingSuccess = {
  ok: true;
  bookingId: string;
  personId: string;
  personName: string;
  /**
   * The seat is real and it is **held**: this booking attached itself to an
   * existing person on something short of proof, so the row is stamped
   * `identityUnconfirmedAt`, readiness fails closed, and none of that person's
   * cards, waiver or package reach the seat until a staffer confirms it
   *.
   *
   * Reported rather than left for the caller to re-read, because the caller
   * that most needs it is the one furthest from the row: every staff seating
   * door answered a plain "Added" for a held seat, and the staffer learned the
   * seat was held on the next tap — a check-in refusal, three screens from the
   * confirm control.
   */
  identityUnconfirmed: boolean;
  /** Whether every seat in the linked date-request offer is actively booked. */
  dateRequestPartyComplete?: boolean;
  admissionAdvisory?: BookingAdmissionAdvisory;
};

export type BookingOutcome = BookingSuccess | BookingRefusal;

export type BookingPartyOutcome =
  | {
      ok: true;
      bookings: Array<{
        bookingId: string;
        personId: string;
        personName: string;
        /** {@link BookingSuccess.identityUnconfirmed}, per seat. */
        identityUnconfirmed: boolean;
        admissionAdvisory?: BookingAdmissionAdvisory;
      }>;
    }
  | (BookingRefusal & {
      /**
       * Which request in the submitted array the rollback happened on
       * (task 25) — a caller can then point a per-member error at the right
       * fieldset instead of a generic top-of-form banner that reads as if
       * the first diver were the problem when it was a later one. Present
       * for every failure; a caller only has field positions to highlight
       * for reasons that are actually about one member (`already_booked`).
       */
      failedIndex: number;
    });
