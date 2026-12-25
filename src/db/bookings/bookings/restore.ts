import { and, eq, isNull, sql } from "drizzle-orm";
import { arrivalTrailHighWater } from "@/db/boarding/arrival-provenance";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { spendOpenSightingsOfSeat } from "@/db/boarding/open-sightings";
import {
  dateRequestOfferBookingFor,
  lockDateRequestOffer,
} from "@/db/bookings/date-request-offer-bookings";
import { lockSeat } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { resetReturnedTripCreditForReopenedBooking } from "@/db/money/trip-credit-release";
import { recordSeatChange } from "@/db/platform/operations";
import { bookings, includingRemoved, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { heldSeatCounts, sellableCapacity } from "@/db/trips/trips-queries";
import { isDiver, seatRefusal } from "@/lib/bookings/participant-types";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import type { CourseAdmissionRefusal } from "@/lib/training/course-admission";
import { courseSeatRefusal } from "./course-seats";
import { settlePackageCoverage } from "./packages";

const PAYMENT_HOLD_OF_ITS_EARLIER_LIFE_CLEARED = {
  groupHoldUntil: null,
  groupHoldExpiredAt: null,
} satisfies Partial<typeof bookings.$inferInsert>;

export type RestoreBookingOutcome =
  | "restored"
  /** The boat has room, but not a diver's seat (`trips.diver_capacity`). */
  | "divers_full"
  /**
   * The departure itself is gone — the crew stood it down, so there is no
   * manifest left to put anyone back on. Narrower than
   * `createBookingRecord`'s `trip_unavailable` on purpose: that word covers
   * three states a *new* seat can't be sold into, and only one of them is a
   * reason to refuse an undo. See `restoreBooking` for the other two.
   */
  | "trip_cancelled"
  | "already_active"
  | "trip_full"
  /**
   * The session's own gates, asked again: since the removal the session can
   * have lost its last instructor, the student's card can have been revoked,
   * or a date of birth recorded that the session's day finds too young.
   */
  | CourseAdmissionRefusal
  | "date_request_departure_conflict"
  | "date_request_offer_unavailable"
  | "date_request_party_full"
  | "not_found";

/**
 * Undo of a roster removal. Only a currently-cancelled booking is restorable,
 * and only if the seat is still free — a waitlisted diver may have taken it
 * between the remove and the undo, and silently exceeding capacity would put
 * more divers on the manifest than the boat holds.
 *
 * "Free" means free under **both** limits the booking path applies: the trip's
 * own capacity and, on a ratio-gated course session, the crew's seat cap
 * (`courseSeatCapacity`). Undo is a seat-granting write like any other, and
 * checking capacity alone left the tightest control in the product one misclick
 * from being exceeded — remove a diver from a four-seat DSD, let a walk-up book
 * the freed seat, then tap Undo and a fifth uncertified first-timer joins one
 * instructor with no refusal at all.
 *
 * The trip itself is checked too, but only for the one state that makes an
 * undo meaningless: **cancelled**. An undo is not a new booking, and the two
 * remaining conditions `createBookingRecord` insists on are deliberately not
 * copied here.
 *
 * - *Conditions hold.* A hold means "existing bookings remain valid, new
 *   bookings pause" (glossary). The diver whose row was mis-tapped is an
 *   existing booking; putting them back is undoing a clerical slip, not
 *   selling a seat the hold was meant to stop.
 * - *Already departed.* `cancelBooking` refuses only a diver marked aboard a
 *   boat that has left (H-20261015-aboard-diver-removal-at); every other row can still be removed at sea —
 *   a departed trip is still `scheduled` and roll call stays live. Refusing
 *   the undo there would make a misclick on an at-sea manifest permanent, and
 *   the two errors are not symmetric: an under-listed manifest costs a
 *   search, an over-listed one costs a tap.
 *
 * Capacity and every course-session gate still bind in both cases, so a seat
 * that has genuinely been taken is still refused, and so is a student the
 * session could not sell to now (no instructor, no card, too young).
 */
export async function restoreBooking(
  db: AppDb,
  shopId: string,
  bookingId: string,
  /** The staffer who put the seat back, for the trail line written with it. */
  trail?: { actorPersonId: string },
): Promise<RestoreBookingOutcome> {
  return db.transaction((tx) => restoreBookingIn(tx, shopId, bookingId, trail));
}

async function recordMergedInto(
  tx: DbExecutor,
  shopId: string,
  personId: string,
): Promise<string | null | undefined> {
  const [person] = await tx
    .select({ mergedIntoPersonId: peopleWithRemoved.mergedIntoPersonId })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  return person?.mergedIntoPersonId;
}

async function seatOfTheRecordThisDiverWasMergedInto(
  tx: DbExecutor,
  seat: { shopId: string; tripId: string; personId: string },
): Promise<{ merged: false } | { merged: true; keptBookingId: string | undefined }> {
  let keptPersonId = seat.personId;
  for (
    let next = await recordMergedInto(tx, seat.shopId, keptPersonId);
    next;
    next = await recordMergedInto(tx, seat.shopId, keptPersonId)
  ) {
    keptPersonId = next;
  }
  if (keptPersonId === seat.personId) return { merged: false };
  const [kept] = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, seat.shopId),
        eq(bookings.tripId, seat.tripId),
        eq(bookings.personId, keptPersonId),
      ),
    )
    .limit(1);
  return { merged: true, keptBookingId: kept?.id };
}

async function restoreBookingIn(
  tx: DbExecutor,
  shopId: string,
  bookingId: string,
  trail?: { actorPersonId: string },
): Promise<RestoreBookingOutcome> {
  // Same trip-row lock as createBooking, taken before the booking is read:
  // another tap may be undoing, moving or selling this very seat.
  if (!(await lockSeat(tx, { shopId, bookingId }))) return "not_found";
  const locked = await tx
    .select()
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  const booking = firstRow(locked, "the seat under its departure's lock");
  // A double-tapped Undo (or a checked-in/no-show booking) is already on
  // the roster — restoring would clobber that state, not undo a removal.
  if (booking.status !== "cancelled") return "already_active";
  const livesOn = await seatOfTheRecordThisDiverWasMergedInto(tx, booking);
  if (livesOn.merged) {
    return livesOn.keptBookingId
      ? restoreBookingIn(tx, shopId, livesOn.keptBookingId, trail)
      : "not_found";
  }

  const [trip] = await tx
    .select()
    .from(tripsWithDeleted)
    .where(and(eq(tripsWithDeleted.id, booking.tripId), isNull(tripsWithDeleted.deletedAt)))
    .limit(1);
  if (!trip) return "not_found";
  // Read under the same lock. A cancelled departure has no roster to
  // restore onto; reinstating the trip is the recovery, and then the undo
  // works. No hold check and no departure-time check here — see the doc
  // comment for why an undo is not a new booking.
  if (trip.status === "cancelled") return "trip_cancelled";
  const dateRequestLink = await dateRequestOfferBookingFor(tx, { shopId, bookingId });
  if (dateRequestLink?.scope === "departure" && dateRequestLink.requestId) {
    const pinnedOffer = await lockDateRequestOffer(tx, {
      shopId,
      tripId: trip.id,
      requestId: dateRequestLink.requestId,
      excludeBookingId: bookingId,
    });
    if (typeof pinnedOffer === "string") return pinnedOffer;
  }
  // Both limits, exactly as a new seat is measured: the boat against every
  // held seat, the divers-only limit against divers (ADR
  // 20261007-participant-types).
  // The boat's certificate caps it under the same lock (H-20261009-certificate-caps-seats).
  const held = await heldSeatCounts(tx, trip.shopId, trip.id);
  const full = seatRefusal(
    booking.participantType,
    { ...trip, capacity: await sellableCapacity(tx, trip) },
    held,
  );
  if (full) return full;

  // The course session's gates, every one the sale asks: staffing, the student's card and age, then the crew's ratio,
  // counting students, the divers on the session. Asked as
  // the staff door asks them, because only staff undo a removal.
  const courseRefusal = await courseSeatRefusal(tx, {
    trip,
    actor: "staff",
    personId: booking.personId,
    student: isDiver(booking.participantType),
    studentsHeld: held.divers,
  });
  if (courseRefusal) return courseRefusal;

  // **No `tripAdmissionFor` here, on purpose**. A
  // charter's own card gate is the weaker, booking-time half
  // (`src/lib/bookings/trip-admission.ts`): it never refuses someone the boarding-time
  // gate would clear, and it refuses nobody it cannot also stop at the rail.
  // A seat taken back is a seat the shop already sold, so the gate is not
  // re-asked here; `calculateReadiness` still holds the diver at the dock if
  // the card that admitted them is gone (`moveBooking` asks it because a move
  // sells a different departure). A course session is the exception above:
  // its gates are the session's only admission rule.

  await resetReturnedTripCreditForReopenedBooking(tx, shopId, bookingId);
  await tx
    .update(bookings)
    // A seat back on the boat carries no turned-away reason from its last
    // life (`bookings_turned_away_is_released`), and none of its arrivals:
    // the desk sees them again (ADR 20261104-arrival-is-a-trail, decision 5).
    .set({
      status: "booked",
      offlineAssignmentGeneration: sql`${nextOfflineGeneration(bookings.offlineAssignmentGeneration)}`,
      arrivalTrailAfterSeq: arrivalTrailHighWater,
      seatReopenedAt: nowDate(),
      turnedAwayReason: null,
      turnedAwayAt: null,
      ...PAYMENT_HOLD_OF_ITS_EARLIER_LIFE_CLEARED,
      // Money owed after the cancel was owed for that cancel: a seat back on
      // the boat owes none, and a later cancel decides again.
      cancellationRefundOwedAt: null,
      cancellationRefundOwedReason: null,
      cancellationRefundOwedBy: null,
    })
    .where(and(eq(bookings.id, bookingId), eq(bookings.status, "cancelled")));
  await settlePackageCoverage(tx, {
    shopId,
    personId: booking.personId,
    bookingId,
    identityUnconfirmed: booking.identityUnconfirmedAt !== null,
    trip,
    participantType: booking.participantType,
  });
  await spendOpenSightingsOfSeat(tx, shopId, bookingId, nowDate());
  if (trail) {
    await recordSeatChange(tx, {
      shopId,
      tripId: trip.id,
      actorPersonId: trail.actorPersonId,
      bookingId,
      code: "booking_restored",
    });
  }
  return "restored";
}
