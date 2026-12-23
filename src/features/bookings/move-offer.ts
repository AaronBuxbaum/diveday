import { and, asc, eq, gt, isNull, lte, ne, notExists, sql } from "drizzle-orm";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { tripAdmissionFor, tripCourseCrewCounts } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { hasMoveAsk } from "@/db/messages/inbound-messages";
import { bookings, courses, trips, tripsWithDeleted } from "@/db/schema/index";
import { heldSeatCounts, seatHeld, sellableCapacity, tripSellableSeatsSql } from "@/db/trips/trips";
import { isDiver, seatRefusal } from "@/lib/bookings/participant-types";
import { seatListPriceCents } from "@/lib/money/deposits";
import { courseSeatCapacity, courseSession } from "@/lib/training/course-ratios";

/** The card renders on an unthrottled GET and each candidate costs a few reads, so SQL takes only this many. */
export const MOVE_OFFER_CANDIDATES = 5;

export type MoveOffer = { tripId: string; title: string; startsAt: Date };

/**
 * The one boat a called-off seat is offered (H-20261022-called-off-boat-offers): soonest same-kind departure, same price or lower, with a seat this diver could buy today.
 * Advice, never a gate: the tap files a move ask, and `moveBooking` re-reads every limit under the trip lock. Read from the booking at `shopId`, and re-run by the action rather than trusting a posted trip id.
 */
export async function strandedMoveOffer(
  db: AppDb,
  input: { shopId: string; bookingId: string; now: Date },
): Promise<MoveOffer | null> {
  const { shopId, bookingId, now } = input;
  const [seat] = await db
    .select({
      personId: bookings.personId,
      status: bookings.status,
      participantType: bookings.participantType,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      tripId: trips.id,
      tripStatus: trips.status,
      // `recordMoveAsk` refuses a checked-in seat.
      checkedIn: seatCheckedIn,
      courseId: trips.courseId,
      priceCents: trips.priceCents,
      snorkelerPriceCents: trips.snorkelerPriceCents,
      riderPriceCents: trips.riderPriceCents,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, shopId)))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (seat?.status !== "booked" || seat.checkedIn || seat.tripStatus !== "cancelled") return null;
  // A held seat's link may be in someone else's hands.
  if (seat.identityUnconfirmedAt !== null) return null;

  const course = seat.courseId
    ? ((
        await db
          .select()
          .from(courses)
          .where(and(eq(courses.id, seat.courseId), eq(courses.shopId, shopId)))
          .limit(1)
      )[0] ?? null)
    : null;
  const paid = seatListPriceCents(seat, course, seat.participantType);
  if (paid === null) return null;

  // SQL narrows so the cap counts only candidates; the loop re-checks each exactly.
  const priceColumn = isDiver(seat.participantType)
    ? seat.courseId
      ? null
      : tripsWithDeleted.priceCents
    : seat.participantType === "snorkeler"
      ? tripsWithDeleted.snorkelerPriceCents
      : tripsWithDeleted.riderPriceCents;
  const candidates = await db
    .select()
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.status, "scheduled"),
        eq(tripsWithDeleted.conditionsHold, false),
        eq(tripsWithDeleted.isRehearsal, false),
        eq(tripsWithDeleted.isPrivate, false),
        ne(tripsWithDeleted.id, seat.tripId),
        gt(tripsWithDeleted.startsAt, now),
        seat.courseId
          ? eq(tripsWithDeleted.courseId, seat.courseId)
          : isNull(tripsWithDeleted.courseId),
        priceColumn ? lte(priceColumn, paid) : undefined,
        notExists(
          db
            .select({ id: bookings.id })
            .from(bookings)
            .where(
              and(
                eq(bookings.shopId, shopId),
                eq(bookings.tripId, tripsWithDeleted.id),
                eq(bookings.personId, seat.personId),
              ),
            ),
        ),
        sql`(select count(*) from ${bookings} where ${and(eq(bookings.tripId, tripsWithDeleted.id), seatHeld)}) < ${tripSellableSeatsSql(tripsWithDeleted)}`,
      ),
    )
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id))
    .limit(MOVE_OFFER_CANDIDATES);

  for (const target of candidates) {
    const id = target.id;
    const price = seatListPriceCents(target, course, seat.participantType);
    if (price === null || price > paid) continue;
    const held = await heldSeatCounts(db, shopId, id);
    const capacity = await sellableCapacity(db, target);
    if (seatRefusal(seat.participantType, { ...target, capacity }, held)) continue;
    if (target.courseId && isDiver(seat.participantType)) {
      const { instructorCount, assistantCount } = await tripCourseCrewCounts(db, {
        shopId,
        tripId: id,
      });
      if (instructorCount === 0) continue;
      const seatCap = courseSeatCapacity(
        courseSession(course, target.diveMode),
        instructorCount,
        assistantCount,
      );
      if (seatCap !== null && held.divers >= seatCap) continue;
    }
    const admission = await tripAdmissionFor(db, {
      shopId,
      trip: { id, courseId: target.courseId },
      person: { id: seat.personId },
      identityUnconfirmed: false,
      participantType: seat.participantType,
    });
    if (!admission.admitted) continue;
    return { tripId: id, title: target.title, startsAt: target.startsAt };
  }
  return null;
}

/** The asked line once an ask stands, otherwise the boat to ask for. Null leaves the card as it was. */
export type StrandedMoveAsk = { state: "asked" } | { state: "open"; offer: MoveOffer };

export async function strandedMoveAsk(
  db: AppDb,
  input: { shopId: string; bookingId: string; now: Date },
): Promise<StrandedMoveAsk | null> {
  if (
    await hasMoveAsk(db, {
      shopId: input.shopId,
      bookingId: input.bookingId,
      calledOff: true,
    })
  ) {
    return { state: "asked" };
  }
  const found = await strandedMoveOffer(db, input);
  return found ? { state: "open", offer: found } : null;
}
