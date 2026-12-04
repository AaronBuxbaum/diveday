import type { SiteCertRequirement } from "@/lib/boarding/readiness";
import {
  offeredParticipantTypes,
  type ParticipantType,
  seatRefusal,
} from "@/lib/bookings/participant-types";
import { decideTripAdmission, type TripAdmissionEvidence } from "@/lib/bookings/trip-admission";
import { type CourseSeatInTraining, inTrainingBefore } from "@/lib/training/in-training";
import type { TripLevelRequirement } from "@/lib/training/training-mark";

/**
 * **Which departures a blown-out diver should actually be offered.**
 *
 * When the captain calls a weather blow-out (glossary, ADR
 * 20260804-blowout-cascade), every booked diver gets one message with
 * rebooking options. The options are worth nothing if half of them are boats
 * the diver would be refused at the counter — so each diver's list is
 * filtered through the *same* booking-time gate every real booking runs,
 * `decideTripAdmission`, never a parallel reimplementation of it. Everything
 * here is pure: the db layer gathers the candidates and the diver's evidence,
 * this module decides.
 *
 * A candidate survives only when the seat is genuinely offerable:
 *
 * - **scheduled and still in the future** — a cancelled or departed trip is
 *   not a plan;
 * - **inside the offer horizon** — a blown-out Saturday diver wants next
 *   week, not next season;
 * - **not the blown-out trip itself**, whatever state the caller passes it in;
 * - **has a free seat of the diver's own type** — an offer onto a full boat,
 *   or a diver's offer onto a boat whose diver seats are all taken, is a
 *   second disappointment queued behind the first (`seatRefusal`);
 * - **sells the seat's type** — a rider is offered only departures that
 *   price a rider's seat, a snorkeler a snorkeler's (`offeredParticipantTypes`,
 *   ADR 20261007-participant-types);
 * - **not a course session** — enrolment has its own admission rule
 *   (`course_prerequisite`, prepaid curriculum, multi-day commitment), so a
 *   charter seat is never "replaced" by a class;
 * - **not a trip the diver already holds a seat on** — they don't need a link
 *   to a boat they're already booked on;
 * - **admission-eligible** — `decideTripAdmission` over the trip's own
 *   requirement row, its sites' inherent gates, and the diver's certification
 *   evidence at this shop, with the levels their booked courses reach before
 *   the candidate sails (`inTrainingBefore`), as at the booking door.
 *
 * Zero survivors is a legitimate answer, not an error: the message still goes
 * out with the cancellation and the money story, pointing at the public
 * schedule instead of a list (the "graceful no-alternatives shape").
 */

/** How far ahead an offer may reach. Weather rebooking is a near-future decision. */
export const BLOWOUT_OFFER_HORIZON_DAYS = 30;

/** At most this many alternatives per diver — a choice, not a catalog. */
export const BLOWOUT_MAX_OFFERS = 3;

/** One departure as the offer computation sees it. */
export type BlowoutCandidateTrip = {
  id: string;
  startsAt: Date;
  status: "scheduled" | "cancelled";
  capacity: number;
  /** Non-cancelled bookings currently holding seats. */
  activeBookings: number;
  /** Those of them that are divers' seats; absent means every seat is a diver's. */
  activeDivers?: number;
  /** The divers-only limit, when the departure states one. */
  diverCapacity?: number | null;
  /** The snorkeler and rider prices; a null price is a seat type not sold. */
  snorkelerPriceCents?: number | null;
  riderPriceCents?: number | null;
  /** True when the departure is a scheduled course session (`trips.course_id`). */
  courseSession: boolean;
  /** The existing trip mode; absent candidates retain the ordinary boat behavior. */
  diveMode?: "boat" | "shore" | "pool";
  /** The trip's own requirement row, or null when the shop configured none. */
  requirement: TripLevelRequirement | null;
  /** Every site the trip visits, folded into one gate (`combineSiteRequirements`). */
  siteRequirement: SiteCertRequirement | null;
};

/** One blown-out diver as the offer computation sees them. */
export type BlowoutDiverContext = {
  /** The diver's certification evidence at this shop — the rows admission reads. */
  evidence: TripAdmissionEvidence;
  /** H-20260724-one-person-per-email: certs on the record are not provably this person's; admission fails open. */
  identityUnconfirmed: boolean;
  /** Trips this person already actively holds a seat on (any status but cancelled). */
  bookedTripIds: readonly string[];
  /** What the blown-out seat was: offered the same kind of seat elsewhere. Absent means diver. */
  participantType?: ParticipantType;
  /**
   * The diver's course seats (`listCourseSeatsInTraining`), so a departure
   * after a course they are booked on is offered exactly as the booking door
   * would sell it (issue #2058). Absent means none.
   */
  courseSeats?: readonly CourseSeatInTraining[];
};

export type BlowoutOfferInput = {
  /** The blown-out trip — never offerable, whatever state its candidate row is in. */
  cancelledTripId: string;
  now: Date;
  candidates: readonly BlowoutCandidateTrip[];
  diver: BlowoutDiverContext;
  horizonDays?: number;
  maxOffers?: number;
  /** Explicit staff choices, applied only to existing shore/pool departures. */
  preferredTripIds?: readonly string[];
};

/**
 * The trip ids this diver should be offered, soonest first, capped at
 * `maxOffers`. Pure and deterministic — same inputs, same offers — which is
 * what makes a resumed cascade reproducible.
 */
export function qualifyingAlternatives(input: BlowoutOfferInput): string[] {
  const horizonDays = input.horizonDays ?? BLOWOUT_OFFER_HORIZON_DAYS;
  const maxOffers = input.maxOffers ?? BLOWOUT_MAX_OFFERS;
  const horizonEnd = input.now.getTime() + horizonDays * 24 * 60 * 60 * 1_000;
  const alreadyBooked = new Set(input.diver.bookedTripIds);
  const type = input.diver.participantType ?? "diver";

  // Soonest first, then id, so a cap falling between two same-minute
  // departures keeps the same one whatever order they arrived in (#2176).
  return input.candidates
    .filter((candidate) => {
      if (candidate.id === input.cancelledTripId) return false;
      if (candidate.status !== "scheduled") return false;
      if (candidate.courseSession) return false;
      const startsAtMs = candidate.startsAt.getTime();
      if (startsAtMs + 60 * 60 * 1000 <= input.now.getTime() || startsAtMs > horizonEnd)
        return false;
      if (!offeredParticipantTypes({ priceCents: null, ...candidate }).includes(type)) return false;
      const held = {
        aboard: candidate.activeBookings,
        divers: candidate.activeDivers ?? candidate.activeBookings,
      };
      if (seatRefusal(type, candidate, held) !== null) return false;
      if (alreadyBooked.has(candidate.id)) return false;
      return decideTripAdmission({
        requirement: candidate.requirement,
        siteRequirement: candidate.siteRequirement,
        evidence: {
          ...input.diver.evidence,
          levelsInTraining: inTrainingBefore(
            input.diver.courseSeats ?? [],
            candidate,
            input.now,
          ).map((course) => course.level),
        },
        identityUnconfirmed: input.diver.identityUnconfirmed,
        participantType: type,
      }).admitted;
    })
    .sort((a, b) => compareBlowoutOffers(a, b, input.preferredTripIds ?? []))
    .slice(0, maxOffers)
    .map((candidate) => candidate.id);
}

/** Preferred non-boat options first, then the existing soonest/id order. */
export function compareBlowoutOffers(
  a: Pick<BlowoutCandidateTrip, "id" | "startsAt" | "diveMode">,
  b: Pick<BlowoutCandidateTrip, "id" | "startsAt" | "diveMode">,
  preferredTripIds: readonly string[],
): number {
  const preferred = (trip: typeof a) =>
    (trip.diveMode === "shore" || trip.diveMode === "pool") && preferredTripIds.includes(trip.id);
  return (
    Number(preferred(b)) - Number(preferred(a)) ||
    a.startsAt.getTime() - b.startsAt.getTime() ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
