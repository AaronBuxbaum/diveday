import type { SeatChangeCode } from "@/db/platform/operations";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import {
  refusalIsLevelOnly,
  type SelfDeclaration,
  type TripAdmissionRefusal,
} from "@/lib/bookings/trip-admission";
import type { CourseAdmissionRefusal } from "@/lib/training/course-admission";
import type { ReEntryAsk } from "@/lib/training/re-entry";
import type { DiveIntent } from "@/lib/trips/dive-intent";

/** A walk-in by name (email optional, no dedup without one) or a returning diver picked by identity: enter once, reuse everywhere. */
type BookingPerson =
  | {
      personId: string;
      /**
       * Set when the person came off the counter's name prompt: the name test (`personNamesMatch`, see
       * {@link nameMatchLeavesIdentityInDoubt}) may hold the seat (H-20260724-one-person-per-email) until a staffer
       * confirms. A search pick lands released, by owner ruling (H-20260916-unconfirmed-identity-withhold-cost): do not add
       * the flag to the search door, narrow the search, anchor the phone match or raise its digit floor. Pinned in
       * `seat-diver.test.ts`.
       */
      fromNameMatch?: { typedName: string };
      freshPerson?: undefined;
    }
  | {
      fullName: string;
      email?: string;
      phone?: string;
      freshPerson?: FreshPersonDetails;
      unnamedGuest?: boolean;
    };

/** First-seating details (emergency contact, birth date) written in the booking's transaction, only on an email-less new row. */
export type FreshPersonDetails = {
  emergencyContactName?: string;
  emergencyContactPhone?: string;
  /** `YYYY-MM-DD`, already checked by the caller. */
  dateOfBirth?: string;
};

/** The booker's own declaration; "not certified yet" is recorded but never refuses a sale (`self-declared-cards.test.ts`). */
type BookingDeclaration = SelfDeclaration & { noCertification?: boolean };

export type BookingRequest = {
  shopId: string;
  tripId: string;
  /** Explicit request context; no person identity is inferred. */
  dateRequestInterestId?: string;
  /**
   * Who is booking. `"public"` skips the minimum-age gate: refusing there would be an age oracle about a minor for any
   * guessed address; readiness still catches an under-age seat. Required, so no caller reopens the oracle by omission.
   */
  actor: "staff" | "public";
  /** The diver's dive purpose (ADR 20260904-reef-all-the-way-down, D12); a soft cue, never a gate. */
  diveIntent?: DiveIntent;
  /** A re-entry diver's one ask (D18); gates nothing. */
  reEntryAsk?: ReEntryAsk;
  /** Self-declared certification (ADR 20260820-attested-at-booking-verified-at-boarding), written only on a completed booking. */
  declared?: BookingDeclaration;
  /**
   * `"enforce"` (default) refuses `trip_prerequisite`; `"advise"` sells and returns `admissionAdvisory`. Only the public
   * form advises; reschedule, seat claims (ADR 20260804-seat-claim-links) and staff seating keep the refusal.
   */
  admissionGate?: "enforce" | "advise";
  /** The referring partner (`partnerReferralSlug`), public form only, re-normalised from the cookie; unslugged is null. */
  referralSource?: string | null;
  /**
   * The booker said this diver is under 18 (H-20260730-minimum-age-gate-data): stamped on the seat, never the person.
   * Gates nothing at sale (H-20260724-minimum-age-gate-fail); the guardian rule reads it without a birth date.
   */
  minorDeclared?: boolean;
  /** The age beside "Under 18" (0 to 17), kept only with `minorDeclared`; informs only. */
  declaredAge?: number;
  /** Participant type (ADR 20261007-participant-types): snorkelers and riders skip cert and diver limits; refused on courses. */
  participantType?: ParticipantType;
  trail?: { actorPersonId: string; code: SeatChangeCode };
} & BookingPerson;

/** Every refusal, as codes. `trip_prerequisite` is the boat's own gate (DOM-M6), with detail; `course_prerequisite` the course's. */
export type BookingRefusal =
  | {
      ok: false;
      reason:
        | "trip_unavailable"
        | "trip_full"
        /** Every diver seat is taken (`trips.diver_capacity`); a non-diver would fit. */
        | "divers_full"
        /** A non-diver seat on a course session. */
        | "participant_type_unavailable"
        | "already_booked"
        | CourseAdmissionRefusal
        | "person_not_found"
        | "date_request_offer_unavailable"
        | "date_request_departure_conflict"
        | "date_request_party_full";
    }
  | { ok: false; reason: "trip_prerequisite"; refusal: TripAdmissionRefusal };

/** What the trip asks that the record does not answer, on a booking sold anyway; readiness still decides boarding. */
export type BookingAdmissionAdvisory = TripAdmissionRefusal;

/**
 * Whether a shortfall may be advised: the caller asked (`"advise"`), it rests on what this submitter just typed, not
 * on the record (H-20260803-booking-form-succeed-fail), and it is the level (specialty and nitrox have no field).
 */
export function advisable(req: BookingRequest, refusal: TripAdmissionRefusal): boolean {
  return (
    req.admissionGate === "advise" && Boolean(req.declared?.level) && refusalIsLevelOnly(refusal)
  );
}

type BookingSuccess = {
  ok: true;
  bookingId: string;
  personId: string;
  personName: string;
  /** The seat is held (`identityUnconfirmedAt`), reported so staff doors can say so at once. */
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
      /** Which submitted request rolled back, so the form can point at that member. */
      failedIndex: number;
    });
