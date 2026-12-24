import { and, asc, count, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { arrivalTrailHighWater, standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { realignTripLinkExpiry } from "@/db/bookings/booking-capability-lifecycle";
import {
  dateRequestOfferBookingFor,
  lockDateRequestOffer,
  moveDateRequestOfferBooking,
} from "@/db/bookings/date-request-offer-bookings";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { releaseUnclaimedGearReservations } from "@/db/gear/gear";
import { rearmTripReminders } from "@/db/messages/reminder-rearm";
import { getBookingPayment } from "@/db/money/payments";
import { resetReturnedTripCreditForReopenedBooking } from "@/db/money/trip-credit-release";
import { recordSeatChange } from "@/db/platform/operations";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  bookings,
  buddyTeamMembers,
  diveParticipationNotes,
  inboundMessages,
  includingRemoved,
  peopleWithRemoved,
  seatMarks,
  tripHelpRequests,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import {
  heldSeatCounts,
  liveBookingJoin,
  seatNotCancelled,
  sellableCapacity,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "@/db/trips/trips-queries";
import { hasArrived } from "@/lib/boarding/presence";
import { participantTypeRefusal } from "@/lib/bookings/booking-gates";
import { isDiver, seatRefusal } from "@/lib/bookings/participant-types";
import type { TripAdmissionRefusal } from "@/lib/bookings/trip-admission";
import { seatListPriceCents, seatPriceRiseCents } from "@/lib/money/deposits";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { sellableSeats } from "@/lib/safety/boat-safety";
import { nowDate } from "@/lib/time/clock";
import type { CourseAdmissionRefusal } from "@/lib/training/course-admission";
import { hasSailed } from "@/lib/trips/trips";
import { courseSeatRefusal, tripAdmissionFor } from "./course-seats";
import { withdrawPendingFareCheckouts } from "./fare-checkouts";
import { releasePackageCoverageForBooking, settlePackageCoverage } from "./packages";
import { tripTakesSeatFrom } from "./seat-write";

/**
 * Why a seat move did not happen. Codes, never sentences: the roster maps each
 * to its own words (docs ADR 20260731-domain-layer-copy-leaks).
 */
export type MoveBookingRefusal =
  /** No booked seat by that id on that departure. */
  | "not_found"
  /** Checked in or marked absent: a day-of state, not a plan to change. */
  | "not_movable"
  /** The departure the seat is on has already sailed. */
  | "departed"
  /** The other departure does not take a seat: gone, held, sailed, a rehearsal, or this one. */
  | "target_unavailable"
  /** A course seat moves only to another session of the same course, and a dive seat only to a dive. */
  | "course_mismatch"
  /** The diver already holds a seat there. */
  | "already_booked"
  /** The diver had a seat there once; seating them there reactivates it. */
  | "earlier_seat"
  /** Other live seats name this one as their party lead. */
  | "leads_party"
  /** Still on a buddy team here: the team is taken apart first, on its own trail. */
  | "on_buddy_team"
  /** The crew has recorded this seat at roll call, or noted it on one of this departure's dives. */
  | "roll_call_started"
  | "trip_full"
  | "divers_full"
  /** The target session's own gates, re-asked: a card can be revoked since the sale. */
  | CourseAdmissionRefusal
  | "trip_prerequisite"
  | "date_request_departure_conflict"
  | "date_request_offer_unavailable"
  | "date_request_party_full";

export type MoveBookingOutcome =
  | {
      ok: true;
      personId: string;
      personName: string;
      fromTripId: string;
      toTripId: string;
      /** When the diver was last told to come: the old departure's start. */
      previousStartsAt: Date;
      /** A paid seat whose new departure lists higher owes this; null when either states no price. */
      owedCents: number | null;
    }
  | { ok: false; reason: Exclude<MoveBookingRefusal, "trip_prerequisite"> }
  | { ok: false; reason: "trip_prerequisite"; refusal: TripAdmissionRefusal };

/**
 * **Move a booked seat to another departure** (ADR
 * 20261013-staff-move-a-seat). The same booking row changes trip, so its
 * order, payment, waiver, readiness link and notes travel with it: nothing is
 * charged and nothing is refunded. A seat that would cost more is said back as
 * `owedCents`, the way a type change says it.
 *
 * The new seat is measured exactly as a new staff seat is: the target trip's
 * row is locked, both capacity limits and the course ratio are read under
 * that lock, and the trip's own certification gate **refuses** (the
 * `admissionGate: "enforce"` posture a reschedule always had), because
 * silently landing a diver on a departure they cannot dive is worse than the
 * refusal.
 *
 * What does not travel is refused rather than rewritten. A seat at roll call,
 * on a buddy team, or leading a party carries the old departure's evidence
 * and relationships; each is undone on its own surface first, with its own
 * trail, and then the seat moves. What stays behind on purpose: the old
 * departure's activity, desk lines, arrival marks and sealed course forms,
 * which are a record of what happened there.
 */
async function moveAdmissionRefusal(
  tx: DbExecutor,
  shopId: string,
  target: typeof tripsWithDeleted.$inferSelect,
  booking: typeof bookings.$inferSelect,
): Promise<Extract<MoveBookingOutcome, { ok: false }> | null> {
  // Capacity, participant type, course ratio, and admission are checked under
  // the target lock, matching the staff-seat path.
  const held = await heldSeatCounts(tx, target.shopId, target.id);
  const full = seatRefusal(
    booking.participantType,
    { ...target, capacity: await sellableCapacity(tx, target) },
    held,
  );
  if (full) return { ok: false, reason: full };
  // A snorkeler or a rider moves only to a session that prices their seat,
  // and is asked none of the course's student gates.
  const typeRefusal = participantTypeRefusal({
    actor: "staff",
    participantType: booking.participantType,
    trip: target,
  });
  if (typeRefusal) return { ok: false, reason: "target_unavailable" };
  // The target session's gates, the same every door asks, at the staff door,
  // read again rather than trusted from the sale: a card can be revoked since,
  // and age is measured on the day the session runs, so an earlier session of
  // the same course can be one the student is still too young for
  // (H-20260724-certification-levels-agency-rules).
  const courseRefusal = await courseSeatRefusal(tx, {
    trip: target,
    actor: "staff",
    personId: booking.personId,
    student: isDiver(booking.participantType),
    studentsHeld: held.divers,
  });
  if (courseRefusal) return { ok: false, reason: courseRefusal };
  const identityUnconfirmed = booking.identityUnconfirmedAt !== null;
  const admission = await tripAdmissionFor(tx, {
    shopId,
    trip: target,
    person: { id: booking.personId },
    identityUnconfirmed,
    participantType: booking.participantType,
  });
  if (!admission.admitted) {
    return { ok: false, reason: "trip_prerequisite", refusal: admission.refusal };
  }
  return null;
}

export async function moveBooking(
  db: AppDb,
  input: {
    shopId: string;
    fromTripId: string;
    toTripId: string;
    bookingId: string;
    now?: Date;
    /** Who moved it: both departures' trail lines are written with the move. */
    actorPersonId?: string;
  },
): Promise<MoveBookingOutcome> {
  if (input.fromTripId === input.toTripId) return { ok: false, reason: "target_unavailable" };
  return db.transaction((tx) => moveBookingIn(tx, input));
}

type MoveSeatInput = {
  shopId: string;
  fromTripId: string;
  toTripId: string;
  bookingId: string;
  now?: Date;
  actorPersonId?: string;
  keepParty?: boolean;
};
type TripRow = typeof tripsWithDeleted.$inferSelect;
type BookingRow = typeof bookings.$inferSelect;
type MoveRefusal = Extract<MoveBookingOutcome, { ok: false }>;

// Both trip rows before the seat (the lock order at `tripTakesSeatFrom`),
// and the two trips in id order, so two moves crossing between the same
// pair of departures never hold one each. The target is `for update`
// because a seat is being added to it; the source only loses one.
async function lockBothTrips(tx: DbExecutor, { shopId, fromTripId, toTripId }: MoveSeatInput) {
  const tripRow = (id: string) =>
    tx
      .select()
      .from(trips)
      .where(and(eq(trips.id, id), eq(trips.shopId, shopId)))
      .limit(1);
  const lockSource = () => tripRow(fromTripId).for("no key update");
  const lockTarget = () => tripRow(toTripId).for("update");
  let source: TripRow | undefined;
  let target: TripRow | undefined;
  if (fromTripId < toTripId) {
    [source] = await lockSource();
    [target] = await lockTarget();
  } else {
    [target] = await lockTarget();
    [source] = await lockSource();
  }
  return { source, target };
}

/** Whether the seat itself may leave its departure now. */
async function seatStaysPut(
  tx: DbExecutor,
  booking: BookingRow,
  source: TripRow,
  now: Date,
): Promise<MoveRefusal | null> {
  const { shopId } = booking;
  // **A seat the desk turned away moves too** (layer 3 review, dde-2 #3):
  // the desk's money line sends staff here before the boat leaves. It lands booked on
  // the new departure; the turn-away was about the old one and stays on its
  // trail. A plain no-show does not move: that is the day's own record.
  const turnedAway = booking.status === "no_show" && booking.turnedAwayAt !== null;
  if (booking.status !== "booked" && !turnedAway) return { ok: false, reason: "not_movable" };
  // Credit-to-new-fare allocation is unsupported; preserve the source payment
  // and all boarding evidence rather than releasing it as part of a move.
  if ((await getBookingPayment(tx, shopId, booking.id))?.provider === "trip_credit")
    return { ok: false, reason: "not_movable" };
  // A diver the desk has checked in on this departure does not move off it:
  // the sighting belongs to this boat, and a move would leave them on the
  // new one as still to come.
  if (
    booking.status === "booked" &&
    hasArrived(
      await standingArrivalStatus(tx, { shopId, tripId: source.id, bookingId: booking.id }),
    )
  ) {
    return { ok: false, reason: "not_movable" };
  }
  // A turned-away seat moves only before the source's scheduled start
  // (layer 3 re-review, dde-3 #4 and #5): after it, the boat may be out with
  // an offline after-dive mark still to sync, and the move would wipe the
  // turn-away from the departure's record. The door then is Remove.
  const departed = turnedAway
    ? now.getTime() >= source.startsAt.getTime()
    : hasSailed(source.startsAt, now);
  if (departed) return { ok: false, reason: "departed" };
  return null;
}

/** What the person or the seat already holds that a move would break: a seat there, a party, a team, a mark. */
async function moveBlockedBy(
  tx: DbExecutor,
  booking: BookingRow,
  source: TripRow,
  target: TripRow,
  keepParty: boolean,
): Promise<MoveRefusal | null> {
  const { shopId } = booking;
  const [earlier] = await tx
    .select({ status: bookings.status })
    .from(bookings)
    .where(and(eq(bookings.tripId, target.id), eq(bookings.personId, booking.personId)))
    .limit(1);
  if (earlier) {
    return {
      ok: false,
      reason: earlier.status === "cancelled" ? "earlier_seat" : "already_booked",
    };
  }
  const [follower] = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.partyLeadBookingId, booking.id),
        seatNotCancelled,
      ),
    )
    .limit(1);
  if (follower && !keepParty) return { ok: false, reason: "leads_party" };
  const [teamed] = await tx
    .select({ id: buddyTeamMembers.id })
    .from(buddyTeamMembers)
    .where(
      and(
        eq(buddyTeamMembers.shopId, shopId),
        eq(buddyTeamMembers.tripId, source.id),
        eq(buddyTeamMembers.bookingId, booking.id),
      ),
    )
    .limit(1);
  if (teamed) return { ok: false, reason: "on_buddy_team" };
  const [rolled] = await tx
    .select({ id: seatMarks.id })
    .from(seatMarks)
    .where(and(eq(seatMarks.shopId, shopId), eq(seatMarks.bookingId, booking.id)))
    .limit(1);
  if (rolled) return { ok: false, reason: "roll_call_started" };
  const [noted] = await tx
    .select({ id: diveParticipationNotes.id })
    .from(diveParticipationNotes)
    .where(
      and(
        eq(diveParticipationNotes.shopId, shopId),
        eq(diveParticipationNotes.tripId, source.id),
        eq(diveParticipationNotes.bookingId, booking.id),
      ),
    )
    .limit(1);
  if (noted) return { ok: false, reason: "roll_call_started" };
  return null;
}

/** Put the seat on its new departure, dropping what was only true of the old one. */
async function reseatBooking(
  tx: DbExecutor,
  booking: BookingRow,
  target: TripRow,
  now: Date,
  keepParty: boolean,
): Promise<void> {
  const { shopId } = booking;
  // The units held for the old day's window are not the new day's. Units
  // already handed over stay with the diver, as on a cancel.
  await releaseUnclaimedGearReservations(tx, { shopId, bookingId: booking.id });
  // A package dive spent on the old departure is given back and the new one
  // settles it again, under the new trip's own rules.
  await releasePackageCoverageForBooking(tx, shopId, booking.id);
  // A reminder already sent for the old departure is the record the diver was
  // told it, not the new one's: stamp it superseded so the next reminder run
  // sends the 7-day and 24-hour reminders for the departure they now sail
  //. Nothing is resent for the old one, and no row is deleted.
  await rearmTripReminders(tx, { shopId, bookingId: booking.id });
  await tx
    .update(bookings)
    .set({
      tripId: target.id,
      offlineAssignmentGeneration: sql`${nextOfflineGeneration(bookings.offlineAssignmentGeneration)}`,
      // A plan belongs to the departure where staff made it.
      trainingPlanInstructorPersonId: null,
      trainingPlanByPersonId: null,
      trainingPlanAt: null,
      // Moving alone leaves the party it was booked in; a party moving
      // together (`moveParty`) keeps it.
      ...(keepParty ? {} : { partyLeadBookingId: null }),
      // Each of these was said about the old departure, so none is true of
      // the new one. Lateness was about the old start. The briefing was on
      // the old day's conditions: the notice carries the new time and
      // meeting point, never the new conditions, so the diver has read
      // nothing about them yet and /ready must say so. "Anything changed?"
      // is asked once per departure. A pickup time was set for the old
      // day's run.
      runningLateAt: null,
      conditionsBriefedAt: null,
      carriedFactsConfirmedAt: null,
      pickupTime: null,
      // A turned-away seat is a booked seat on the new departure, and an
      // arrival from an earlier stay on this one does not come back with a
      // seat moved away and back (ADR 20261104-arrival-is-a-trail, decision 5).
      status: "booked",
      arrivalTrailAfterSeq: arrivalTrailHighWater,
      seatReopenedAt: now,
      turnedAwayReason: null,
      turnedAwayAt: null,
    })
    .where(
      and(
        eq(bookings.id, booking.id),
        eq(bookings.shopId, shopId),
        eq(bookings.status, booking.status),
      ),
    );
  // Its links live by the new departure's end now.
  await realignTripLinkExpiry(tx, { shopId, bookingId: booking.id, endsAt: target.endsAt, now });
}

/** The diver's own open messages about the old departure: one follows the seat, one is answered by the move. */
async function carryOpenAsks(tx: DbExecutor, booking: BookingRow, target: TripRow): Promise<void> {
  const { shopId } = booking;
  // The diver's one open ask follows them: it is about their day, and the
  // new departure's crew is who answers it now. One the old crew already
  // handled is a record of that day, and stays with it.
  await tx
    .update(tripHelpRequests)
    .set({ tripId: target.id })
    .where(
      and(
        eq(tripHelpRequests.shopId, shopId),
        eq(tripHelpRequests.bookingId, booking.id),
        isNull(tripHelpRequests.handledAt),
      ),
    );
  // An "Ask to move" from the booking page (H-20261014-ask-to-move) was about the old
  // departure, and this move is its answer: the Inbox row stops waiting,
  // and the new date's page may be asked about afresh.
  await tx
    .update(inboundMessages)
    .set({ answeredAt: nowDate() })
    .where(
      and(
        eq(inboundMessages.shopId, shopId),
        eq(inboundMessages.channel, "page"),
        eq(inboundMessages.keywordIntent, "move"),
        eq(inboundMessages.bookingId, booking.id),
        isNull(inboundMessages.answeredAt),
      ),
    );
}

/**
 * One seat's move inside a transaction the caller owns: every refusal, every
 * lock and every consequence of {@link moveBooking}, so a single seat and a
 * party's seats are measured by the same code. `keepParty` is the party move's
 * one difference (see {@link moveParty}): the seat keeps its party link and
 * the lead is not refused for the followers who are moving with it.
 */
async function moveBookingIn(tx: DbExecutor, input: MoveSeatInput): Promise<MoveBookingOutcome> {
  const { shopId, fromTripId, toTripId, bookingId } = input;
  const now = input.now ?? nowDate();
  const { source, target } = await lockBothTrips(tx, input);
  if (!source) return { ok: false, reason: "not_found" };
  if (!target) return { ok: false, reason: "target_unavailable" };
  const dateRequestLink = await dateRequestOfferBookingFor(tx, { shopId, bookingId });
  const dateRequestOffer =
    dateRequestLink?.scope === "departure" && dateRequestLink.requestId
      ? await lockDateRequestOffer(tx, {
          shopId,
          tripId: toTripId,
          requestId: dateRequestLink.requestId,
          excludeBookingId: bookingId,
        })
      : null;
  if (typeof dateRequestOffer === "string") return { ok: false, reason: dateRequestOffer };
  const [booking] = await lockSeatRows(
    tx
      .select()
      .from(bookings)
      .where(
        and(
          eq(bookings.id, bookingId),
          eq(bookings.shopId, shopId),
          eq(bookings.tripId, fromTripId),
        ),
      ),
  );
  if (!booking || booking.status === "cancelled") return { ok: false, reason: "not_found" };
  const turnedAway = booking.status === "no_show" && booking.turnedAwayAt !== null;
  const stays = await seatStaysPut(tx, booking, source, now);
  if (stays) return stays;
  if (!tripTakesSeatFrom(target, "staff") || target.isRehearsal || source.isRehearsal) {
    return { ok: false, reason: "target_unavailable" };
  }
  if ((source.courseId ?? null) !== (target.courseId ?? null)) {
    return { ok: false, reason: "course_mismatch" };
  }

  const blocked = await moveBlockedBy(tx, booking, source, target, input.keepParty ?? false);
  if (blocked) return blocked;

  const identityUnconfirmed = booking.identityUnconfirmedAt !== null;
  const admissionRefusal = await moveAdmissionRefusal(tx, shopId, target, booking);
  if (admissionRefusal) return admissionRefusal;

  await reseatBooking(tx, booking, target, now, input.keepParty ?? false);
  if (dateRequestLink && dateRequestOffer) {
    const movedLink = await moveDateRequestOfferBooking(tx, {
      shopId,
      bookingId: booking.id,
      fromOfferId: dateRequestLink.offerId,
      toOfferId: dateRequestOffer.offerId,
    });
    if (!movedLink) throw new Error("locked date request booking link could not follow its move");
  }
  await carryOpenAsks(tx, booking, target);
  // Credit a call-off returned was returned for the old departure: the seat's new one may take it.
  await resetReturnedTripCreditForReopenedBooking(tx, shopId, booking.id);
  await settlePackageCoverage(tx, {
    shopId,
    personId: booking.personId,
    bookingId: booking.id,
    identityUnconfirmed,
    trip: target,
    participantType: booking.participantType,
  });

  const payment = await getBookingPayment(tx, shopId, booking.id);
  const owedCents = isCapturedPaymentStatus(payment?.status)
    ? seatPriceRiseCents(
        seatListPriceCents(source, null, booking.participantType),
        seatListPriceCents(target, null, booking.participantType),
      )
    : 0;
  // A pending checkout quoted the old departure's price. Withdrawn, as a
  // type change withdraws it; a completion that already landed is money
  // that moved, and stays where it is.
  await withdrawPendingFareCheckouts(tx, shopId, booking.id);

  const [person] = await tx
    .select({ fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, booking.personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  // Each departure's trail says what happened to its own roster, committed
  // with the move so neither line can be missing from the log. The same two
  // lines are what the crew of each boat reads on the catch-up strip: one fewer here, one more there. A turned-away seat left the old
  // boat when the desk turned them away, so its line there says so and the
  // strip does not repeat it.
  if (input.actorPersonId) {
    for (const [tripId, code] of [
      [source.id, "seat_moved_away"],
      [target.id, "seat_moved_here"],
    ] as const) {
      await recordSeatChange(tx, {
        shopId,
        tripId,
        actorPersonId: input.actorPersonId,
        bookingId: booking.id,
        code,
        turnedAway,
      });
    }
  }
  return {
    ok: true,
    personId: booking.personId,
    personName: person?.fullName ?? "",
    fromTripId: source.id,
    toTripId: target.id,
    previousStartsAt: source.startsAt,
    owedCents,
  };
}

/** A refused seat inside a party move: thrown to roll the whole transaction back. */
class PartyMoveRefused extends Error {
  readonly bookingId: string;
  readonly outcome: Extract<MoveBookingOutcome, { ok: false }>;
  constructor(bookingId: string, outcome: Extract<MoveBookingOutcome, { ok: false }>) {
    super("party move refused");
    this.bookingId = bookingId;
    this.outcome = outcome;
  }
}

type MovedSeat = Extract<MoveBookingOutcome, { ok: true }> & { bookingId: string };

export type MovePartyOutcome =
  | { ok: true; moved: MovedSeat[] }
  | {
      ok: false;
      /** The seat that was refused: the lead, or the follower the move stopped at. */
      bookingId: string;
      outcome: Extract<MoveBookingOutcome, { ok: false }>;
    };

/**
 * **Move a whole party between departures in one step** (ADR
 * 20261104-move-a-party-as-one). The lead and every live
 * follower move together in **one transaction**, keeping `party_lead_booking_id`,
 * so the new roster shows a family, not four strangers.
 *
 * Each seat goes through the very code a single seat does ({@link moveBookingIn}):
 * both trips are locked in id order first, and the seats then land one by one
 * under the target's lock, so the second seat's capacity, diver and course-ratio
 * checks already count the first. That is the check against the combined head
 * count, with no second rule to drift from the first. **Any refusal rolls the
 * whole party back**: nobody is moved, and the outcome names the seat that
 * stopped it. A seat on a buddy team is still refused (teams are rebuilt on the
 * boat), as is one at roll call, one the desk checked in, or a no-show.
 *
 * `leadBookingId` must be a seat that leads a live party on `fromTripId`; a
 * seat that leads nobody is `not_found` here, and moves through
 * {@link moveBooking}. Notices, waivers and trails are the caller's
 * (`moveParty` in `seat-diver.ts`), once per person.
 */
export async function moveParty(
  db: AppDb,
  input: {
    shopId: string;
    fromTripId: string;
    toTripId: string;
    leadBookingId: string;
    now?: Date;
    actorPersonId?: string;
  },
): Promise<MovePartyOutcome> {
  const { shopId, fromTripId, toTripId, leadBookingId } = input;
  if (fromTripId === toTripId) {
    return {
      ok: false,
      bookingId: leadBookingId,
      outcome: { ok: false, reason: "target_unavailable" },
    };
  }
  try {
    return await db.transaction(async (tx): Promise<MovePartyOutcome> => {
      // Both trips, in id order, before any seat (the lock order `moveBookingIn` keeps).
      const lock = (id: string, mode: "update" | "no key update") =>
        tx
          .select({ id: tripsWithDeleted.id })
          .from(tripsWithDeleted)
          .where(
            and(
              eq(tripsWithDeleted.id, id),
              eq(tripsWithDeleted.shopId, shopId),
              isNull(tripsWithDeleted.deletedAt),
            ),
          )
          .limit(1)
          .for(mode);
      if (fromTripId < toTripId) {
        await lock(fromTripId, "no key update");
        await lock(toTripId, "update");
      } else {
        await lock(toTripId, "update");
        await lock(fromTripId, "no key update");
      }
      const [lead] = await lockSeatRows(
        tx
          .select({ id: bookings.id })
          .from(bookings)
          .where(
            and(
              eq(bookings.id, leadBookingId),
              eq(bookings.shopId, shopId),
              eq(bookings.tripId, fromTripId),
              seatNotCancelled,
            ),
          ),
      );
      const followers = lead
        ? await lockSeatRows(
            tx
              .select({ id: bookings.id })
              .from(bookings)
              .where(
                and(
                  eq(bookings.shopId, shopId),
                  eq(bookings.partyLeadBookingId, leadBookingId),
                  seatNotCancelled,
                ),
              )
              .orderBy(...unshownOrder(asc(bookings.createdAt), asc(bookings.id))),
          )
        : [];
      if (!lead || followers.length === 0) {
        return {
          ok: false,
          bookingId: leadBookingId,
          outcome: { ok: false, reason: "not_found" },
        };
      }
      const moved: MovedSeat[] = [];
      // The followers first, the lead last: the lead's own refusals (a seat it
      // cannot take) then stop the move with every follower already measured.
      for (const id of [...followers.map((row) => row.id), lead.id]) {
        const outcome = await moveBookingIn(tx, {
          shopId,
          fromTripId,
          toTripId,
          bookingId: id,
          now: input.now,
          actorPersonId: input.actorPersonId,
          keepParty: true,
        });
        if (!outcome.ok) throw new PartyMoveRefused(id, outcome);
        moved.push({ ...outcome, bookingId: id });
      }
      return { ok: true, moved };
    });
  } catch (error) {
    if (error instanceof PartyMoveRefused) {
      return { ok: false, bookingId: error.bookingId, outcome: error.outcome };
    }
    throw error;
  }
}

/**
 * The departures a seat on this one could move to: this shop's, live,
 * scheduled, not held, not rehearsals, not yet left, and of the same kind
 * (another session of the same course, or another dive). The roster's "Move
 * to another departure" lists these; `moveBooking` is still the gate, so a
 * departure that fills between the list and the tap is refused there. Each
 * says the seats it still sells (certificate-capped, seat-holding bookings
 * counted), so "Carry the wait list" never offers a full boat as though it
 * could help (dive-domain review r4-4, N9).
 */
export async function listSeatMoveTargets(
  db: AppDb,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
  limit = 30,
): Promise<{ id: string; title: string; startsAt: Date; seatsLeft: number }[]> {
  const [trip] = await db
    .select({ courseId: trips.courseId })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  if (!trip) return [];
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      capacity: tripsWithDeleted.capacity,
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
      held: count(bookings.id),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .where(
      and(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          eq(tripsWithDeleted.status, "scheduled"),
          eq(tripsWithDeleted.conditionsHold, false),
          eq(tripsWithDeleted.isRehearsal, false),
          ne(tripsWithDeleted.id, tripId),
          gt(tripsWithDeleted.startsAt, now),
          trip.courseId
            ? eq(tripsWithDeleted.courseId, trip.courseId)
            : isNull(tripsWithDeleted.courseId),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id))
    .limit(limit);
  return rows.map(
    ({
      id,
      title,
      startsAt,
      capacity,
      certifiedPassengers,
      boatCapacity,
      assignedCrewCount,
      held,
    }) => ({
      id,
      title,
      startsAt,
      seatsLeft: Math.max(
        0,
        sellableSeats(capacity, certifiedPassengers, boatCapacity, assignedCrewCount) - held,
      ),
    }),
  );
}
