import { and, eq, getViewSelectedFields, isNull } from "drizzle-orm";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import { effectiveCausalRowsForDb } from "@/db/boarding/roll-call-recount";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { releaseUnclaimedGearReservations } from "@/db/gear/gear";
import { getBookingPayment } from "@/db/money/payments";
import { currentTripCreditCoverage } from "@/db/money/trip-credit-ledger";
import { recordDeskLine, recordTripActivity } from "@/db/platform/operations";
import {
  bookings,
  buddyTeamMembers,
  gearItemKind,
  includingRemoved,
  peopleWithRemoved,
  seatMarks,
  tripsWithDeleted,
} from "@/db/schema";
import { dropTrainingMarkWithin } from "@/db/training/training-marks";
import { rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { heldSeatCounts } from "@/db/trips/trips-queries";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness";
import { participantTypeRefusal } from "@/lib/bookings/booking-gates";
import {
  holdsRegisterKind,
  isDiver,
  type ParticipantType,
  typeChangeRefusal,
} from "@/lib/bookings/participant-types";
import type { TripAdmissionRefusal } from "@/lib/bookings/trip-admission";
import { seatListPriceCents, seatPriceRiseCents } from "@/lib/money/deposits";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { nowDate } from "@/lib/time/clock";
import { hasReturned } from "@/lib/trips/trips";
import { tripAdmissionFor } from "./course-seats";
import { withdrawPendingFareCheckouts } from "./fare-checkouts";
import { releasePackageCoverageForBooking, settleConfirmedPackageCoverage } from "./packages";

export type SetParticipantTypeOutcome =
  | {
      ok: true;
      changed: boolean;
      from: ParticipantType;
      tripId: string;
      /**
       * A paid seat whose new type lists higher than its old one: the
       * difference, which nothing collects. Null when either states no price. The
       * staffer is told and the catch-up strip says it (`balance_owed`); a
       * payment is still taken the ordinary way, never here.
       */
      owedCents: number | null;
    }
  | {
      ok: false;
      reason: /** No live seat by that id on that departure at this shop. */
        | "not_found"
        /**
         * The departure is cancelled or deleted, or it has come home. Out on
         * the water a seat may still change either way: joining the dive meets
         * the card check and, once boarded, the boarding gate.
         */
        | "trip_unavailable"
        /**
         * A course session: a student cannot stop diving, a passenger cannot
         * start, and a snorkeler or rider changes only to a type the session
         * prices.
         */
        | "participant_type_unavailable"
        /** Becoming a diver, and every diver's seat is taken. */
        | "divers_full"
        /**
         * Leaving the water while on a buddy team. A team is divers who look
         * after each other underwater; a teammate who is now riding leaves a
         * team of one, or a pair that is silently a solo diver. Staff take
         * them off the team first, which is a recorded act on its own trail.
         */
        | "on_buddy_team"
        /**
         * Joining the dive on a seat the rail already recorded boarded at
         * departure, or on any seat once the boat is at sea, when the
         * boarding gate would refuse it as a diver. The
         * boarding record was granted to a snorkeler or a rider; it is never
         * carried over to a diver it would not have been granted to. No
         * override: the gate is the boarding gate, and the crew answer it.
         */
        | "boarded_not_ready";
    }
  | {
      ok: false;
      /**
       * Becoming a diver, and the booking-time card check would refuse this
       * person on this departure. Nothing was written: staff are asked to
       * change it anyway, knowing which card is missing.
       */
      reason: "cert_blocked";
      refusal: TripAdmissionRefusal;
    };

export type SetParticipantTypeInput = {
  shopId: string;
  /** The departure the staffer is looking at. A seat on any other is `not_found`. */
  tripId: string;
  bookingId: string;
  to: ParticipantType;
  /** The staffer making the change, named on the trail and the catch-up strip. */
  actorPersonId: string;
  /**
   * "Change anyway", after a `cert_blocked` answer. Only ever skips the
   * booking-time card check; the boarding gate still asks for the card, and
   * a seat already boarded is refused outright (`boarded_not_ready`). The
   * caller decides who may send it (`can(…, "overrideCertBlock")`).
   */
  confirmCertBlock?: boolean;
};

/**
 * **Change what a seated person is doing on this boat** — the diver whose ears
 * will not clear and who snorkels instead, the partner who decides to dive after
 * all (ADR 20261007-participant-types).
 *
 * The seat stays the same seat: it already holds its place against the boat,
 * so only the divers-only limit can refuse, and only a change *into* diving.
 * Read under the same trip-row lock every seat-granting write takes, so a
 * concurrent booking cannot take the last diver's seat between the count and
 * the write; the booking row is locked too, so two staffers changing one seat
 * at once are serialized rather than both reading the old type.
 *
 * **Leaving the water is the one door that clears a card block without a
 * card**, so it is never silent. Inside this same transaction it writes the
 * departure's trail (who, from what, to what, and which certification blockers
 * the seat stopped facing), which the manifest's catch-up strip also reads,
 * and the seat's `booked_as` stays what it was sold as, so every crew surface
 * says "booked as diver" beside it. A physician's "no" is not a card block and
 * is not cleared: the medical form is the same for every type.
 *
 * **Joining the water runs the booking-time card check** for this person, the
 * same `tripAdmissionFor` a new diver's seat takes. A refusal is returned as
 * `cert_blocked` with the missing card named, and only `confirmCertBlock`
 * writes past it, and only before the time on the board. The boarding gate
 * still asks for the card: a seat not yet boarded meets it at the rail, and a
 * seat the rail recorded boarded at departure, or any seat once the boat is at
 * sea, is re-checked here as a diver, inside this transaction, and the whole
 * change rolls back (`boarded_not_ready`) when it would not pass. At sea no
 * override writes past either check.
 *
 * Money is left where it is (a refund stays staff-initiated, H-20260724-payment-deposit-cancellation-refund), but a
 * pending checkout that quoted this seat at its old type is retired, so it can
 * never be completed at a price for a seat that no longer exists.
 *
 * A nitrox request comes off with the water: enriched air is something a diver
 * breathes, and the column's check refuses it on anybody else's seat.
 */
export async function setBookingParticipantType(
  db: AppDb,
  input: SetParticipantTypeInput,
): Promise<SetParticipantTypeOutcome> {
  const outcome = await changeParticipantType(db, input).catch((error: unknown) => {
    if (error instanceof BoardedNotReady) {
      return { ok: false, reason: "boarded_not_ready" } as const;
    }
    throw error;
  });
  // The rail reads the type on every row; a change made at the desk is a
  // manifest change like a new seat is (ADR 20260804-manifest-web-push).
  if (outcome.ok && outcome.changed) {
    await publishManifestEvent(db, input.shopId, outcome.tripId);
  }
  return outcome;
}

/** Thrown inside the change to roll it back whole; see `boarded_not_ready`. */
class BoardedNotReady extends Error {}

/** Whether the newest departure-checkpoint roll call for this seat is "boarded". */
async function boardedAtDeparture(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  bookingId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ event: getViewSelectedFields(seatMarks), day: rollCallDayIndex(seatMarks) })
    .from(seatMarks)
    .where(
      and(
        eq(seatMarks.shopId, shopId),
        eq(seatMarks.tripId, tripId),
        eq(seatMarks.bookingId, bookingId),
        eq(seatMarks.checkpoint, "departure"),
      ),
    )
    .orderBy(...newestMarkFirst(seatMarks));
  const [newest] = await effectiveCausalRowsForDb(tx, rows);
  return newest?.event.status === "boarded";
}

type TypeRefusal = Extract<SetParticipantTypeOutcome, { ok: false }>;
type LockedSeat = Awaited<ReturnType<typeof lockTripThenSeat>>;
type SeatOnTrip = {
  trip: NonNullable<LockedSeat["trip"]>;
  booking: NonNullable<LockedSeat["booking"]>;
};

// The trip first, then the seat — the order written down at
// `createBookingRecord` — and `no key update`, because the seat comes
// next and the rail may hold it (`lockSeat`).
async function lockTripThenSeat(
  tx: DbExecutor,
  { shopId, tripId, bookingId }: SetParticipantTypeInput,
) {
  const [trip] = await tx
    .select()
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("no key update");
  const [booking] = await lockSeatRows(
    tx
      .select({
        id: bookings.id,
        tripId: bookings.tripId,
        status: bookings.status,
        participantType: bookings.participantType,
        personId: bookings.personId,
        identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      })
      .from(bookings)
      .where(
        and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), eq(bookings.tripId, tripId)),
      ),
  );
  return { trip, booking };
}

/** Whether the seat may change kind at all: its credit, its course, its buddy team, the seats left. */
async function kindChangeRefusal(
  tx: DbExecutor,
  { shopId, to }: SetParticipantTypeInput,
  { trip, booking }: SeatOnTrip,
): Promise<TypeRefusal | null> {
  const from = booking.participantType;
  const existingPayment = await getBookingPayment(tx, shopId, booking.id);
  if (existingPayment?.provider === "trip_credit") {
    const coverage = await currentTripCreditCoverage(tx, shopId, booking.id);
    const nextFare = seatListPriceCents(trip, null, to);
    if (!coverage || nextFare === null || nextFare > coverage.amountCents)
      return { ok: false, reason: "participant_type_unavailable" };
  }
  // On a course session the divers are the students. A student
  // never stops being one by a type change, and a passenger never becomes
  // one: that would skip the course's card, age and ratio gates. Between
  // snorkeling and riding, only at a price the shop named.
  if (
    trip.courseId &&
    (isDiver(from) ||
      isDiver(to) ||
      participantTypeRefusal({ actor: "staff", participantType: to, trip }))
  ) {
    return { ok: false, reason: "participant_type_unavailable" };
  }
  if (isDiver(from) && !isDiver(to)) {
    const [teamed] = await tx
      .select({ bookingId: buddyTeamMembers.bookingId })
      .from(buddyTeamMembers)
      .where(and(eq(buddyTeamMembers.shopId, shopId), eq(buddyTeamMembers.bookingId, booking.id)))
      .limit(1);
    if (teamed) return { ok: false, reason: "on_buddy_team" };
  }
  const refusal = typeChangeRefusal(from, to, trip, await heldSeatCounts(tx, trip.shopId, trip.id));
  return refusal ? { ok: false, reason: refusal } : null;
}

/** The cards a seat joining the dive must show, or the card blocks a seat leaving it is let off. */
async function cardCheck(
  tx: DbExecutor,
  input: SetParticipantTypeInput,
  { trip, booking }: SeatOnTrip,
  atSea: boolean,
): Promise<
  TypeRefusal | { ok: true; certCheck: "none" | "cleared" | "overridden"; cleared: string[] }
> {
  const { shopId, to } = input;
  const from = booking.participantType;
  if (!isDiver(from) && isDiver(to)) {
    const admission = await tripAdmissionFor(tx, {
      shopId,
      trip,
      person: { id: booking.personId },
      identityUnconfirmed: booking.identityUnconfirmedAt !== null,
    });
    if (!admission.admitted) {
      // At sea the person is already aboard, so no rail is left to catch a
      // card the override skipped: there is no
      // "Change anyway" out there, and the boarding gate below answers.
      if (atSea) return { ok: false, reason: "boarded_not_ready" };
      if (!input.confirmCertBlock) {
        return { ok: false, reason: "cert_blocked", refusal: admission.refusal };
      }
      return { ok: true, certCheck: "overridden", cleared: [] };
    }
  } else if (isDiver(from) && !isDiver(to)) {
    // What the seat stops being asked for at the rail, read before the
    // write: the certification family only. A waiver, a medical hold and a
    // payment are everyone's, and keep blocking whatever the type.
    const readiness = await getBookingReadiness(tx, shopId, booking.id);
    const cleared = (readiness?.blockers ?? [])
      .filter((blocker) => READINESS_BLOCKERS[blocker.code].category === "certification")
      .map((blocker) => blocker.code);
    if (cleared.length > 0) return { ok: true, certCheck: "cleared", cleared };
  }
  return { ok: true, certCheck: "none", cleared: [] };
}

/** What a seat holds only because it dives, given back or taken up as it changes. */
async function settleDivingExtras(
  tx: DbExecutor,
  { shopId, to, actorPersonId }: SetParticipantTypeInput,
  booking: SeatOnTrip["booking"],
  now: Date,
): Promise<void> {
  // Prepaid dives follow the water. A seat that stops diving gives back the
  // dives it spent (a link undone, never an amount credited); a seat that
  // starts diving spends one exactly as a fresh diver's seat would, under
  // the same rules (an unpaid, identity-confirmed seat only).
  if (!isDiver(to)) {
    // Nor a training dive: the seat is asked none of a course's forms now.
    await dropTrainingMarkWithin(tx, { shopId, bookingId: booking.id, actorPersonId, now });
    await releasePackageCoverageForBooking(tx, shopId, booking.id, false);
    // And the tagged units the seat will not use now: a rider holds none, a
    // snorkeler the surface kit. Unclaimed only, as a cancellation does;
    // a unit already handed over is with the person and comes home the
    // ordinary way.
    await releaseUnclaimedGearReservations(tx, {
      shopId,
      bookingId: booking.id,
      kinds: gearItemKind.enumValues.filter((kind) => !holdsRegisterKind(to, kind)),
    });
  } else if (booking.identityUnconfirmedAt === null) {
    await settleConfirmedPackageCoverage(tx, {
      shopId,
      bookingId: booking.id,
      personId: booking.personId,
    });
  }
}

async function recordTypeChange(
  tx: DbExecutor,
  { shopId, to, actorPersonId }: SetParticipantTypeInput,
  { trip, booking }: SeatOnTrip,
  changed: {
    certCheck: "none" | "cleared" | "overridden";
    cleared: string[];
    atSea: boolean;
    owedCents: number | null;
  },
): Promise<void> {
  const { certCheck, cleared, atSea, owedCents } = changed;
  const from = booking.participantType;
  const [subject] = await tx
    .select({ fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, booking.personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  // One line, read twice: the trail's sentence, and the crew's
  // "Ana Ruiz is snorkeling now" on the catch-up strip, named live through
  // the subject.
  await recordTripActivity(tx, {
    shopId,
    tripId: trip.id,
    actorPersonId,
    bookingId: booking.id,
    subjectPersonId: booking.personId,
    entry: {
      code: "participant_type_changed",
      diver: subject?.fullName ?? "",
      from,
      type: to,
      certCheck,
      cleared: cleared.join(","),
      atSea: atSea ? "yes" : "no",
    },
  });
  // The money a raised price leaves owed is a second fact, which the trail
  // does not hold: a desk-only line.
  if (owedCents !== null && owedCents > 0) {
    await recordDeskLine(tx, {
      shopId,
      tripId: trip.id,
      code: "desk_balance_owed",
      bookingId: booking.id,
      subjectPersonId: booking.personId,
      actorPersonId,
    });
  }
}

async function changeParticipantType(
  db: AppDb,
  input: SetParticipantTypeInput,
): Promise<SetParticipantTypeOutcome> {
  return db.transaction((tx) => changeTypeIn(tx, input));
}

async function changeTypeIn(
  tx: DbExecutor,
  input: SetParticipantTypeInput,
): Promise<SetParticipantTypeOutcome> {
  const { shopId, to } = input;
  const { trip, booking } = await lockTripThenSeat(tx, input);
  if (!booking || booking.status === "cancelled") return { ok: false, reason: "not_found" };
  if (trip?.status !== "scheduled") return { ok: false, reason: "trip_unavailable" };
  const from = booking.participantType;
  if (from === to) return { ok: true, changed: false, from, tripId: trip.id, owedCents: 0 };
  const now = nowDate();
  // Home is final: the head count is closed and the record is what it was.
  // Out on the water a seat may change either way: the partner who rode dive 1 dives the second tank, and the
  // boat that left ten minutes late still has a dock. Joining the dive after
  // the time on the board meets the same two checks it would before it — the
  // booking-time card check below, past which only `confirmCertBlock` writes,
  // and the boarding gate for a seat the rail recorded boarded — and its trail
  // line says it happened at sea. The time on the board, not `hasSailed`'s
  // grace: that buffer is for selling a seat to someone running late.
  if (hasReturned(trip.endsAt, now)) {
    return { ok: false, reason: "trip_unavailable" };
  }
  const atSea = now >= trip.startsAt;
  const seat = { trip, booking };
  const refusal = await kindChangeRefusal(tx, input, seat);
  if (refusal) return refusal;
  const card = await cardCheck(tx, input, seat, atSea);
  if (!card.ok) return card;

  await tx
    .update(bookings)
    .set({ participantType: to, ...(isDiver(to) ? {} : { wantsNitrox: false }) })
    .where(and(eq(bookings.id, booking.id), eq(bookings.shopId, shopId)));
  await settleDivingExtras(tx, input, booking, now);
  // **A boarding record is not carried into the water.** The rail recorded
  // this seat boarded at departure as a snorkeler or a rider; the boarding
  // gate (`recordRollCall`) is asked again, now, as the diver it is
  // becoming, and the whole change rolls back if it would refuse.
  // At sea the same holds with no roll call at all: a seat that is out on
  // the water is aboard whatever the rail recorded, so it is asked the
  // boarding gate now.
  if (isDiver(to) && (atSea || (await boardedAtDeparture(tx, shopId, trip.id, booking.id)))) {
    const readiness = await getBookingReadiness(tx, shopId, booking.id);
    if (readiness?.status !== "ready") throw new BoardedNotReady();
  }
  // A paid seat that now lists higher owes the difference. Said, never
  // collected here.
  const payment = await getBookingPayment(tx, shopId, booking.id);
  const owedCents = isCapturedPaymentStatus(payment?.status)
    ? seatPriceRiseCents(seatListPriceCents(trip, null, from), seatListPriceCents(trip, null, to))
    : 0;
  // A pending checkout quoted this seat at its old type's price. Withdrawn,
  // never completed at a figure for a seat that is no longer that seat; a
  // completion that already landed is money that moved, and is left alone.
  await withdrawPendingFareCheckouts(tx, shopId, booking.id);
  await recordTypeChange(tx, input, seat, {
    certCheck: card.certCheck,
    cleared: card.cleared,
    atSea,
    owedCents,
  });
  return { ok: true, changed: true, from, tripId: trip.id, owedCents };
}
