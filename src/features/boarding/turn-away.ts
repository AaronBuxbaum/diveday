import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { spendSightingsOfReleasedSeat } from "@/db/boarding/boarding-observations";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { onTheWaterByRollCall } from "@/db/boarding/manifests";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { lockSeat } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { expirePendingCheckoutsForBooking } from "@/db/money/checkouts";
import {
  activityEventsAllAudiences,
  bookings,
  includingRemoved,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatHeld, seatNotCancelled } from "@/db/trips/trips";
import { activeStaffRecorderId } from "@/features/boarding/no-show";
import { isCheckedIn } from "@/lib/boarding/presence";
import { type TurnAwayGate, type TurnAwayReason, turnAwayGate } from "@/lib/boarding/turn-away";
import { seatName } from "@/lib/bookings/held-seat";
import { nowDate } from "@/lib/time/clock";

/**
 * **"Turned away" at the desk** (H-20261015-who-may-turn-someone): the
 * diver was seen, readiness would not board them, and the desk sent them home.
 *
 * The seat is released exactly as `markBookingNoShow` releases it
 * (src/features/boarding/no-show.ts): `bookings.status = "no_show"`, so every capacity count,
 * recap, tip, review invitation and dive-day count that leaves a no-show out
 * leaves this diver out too, and "Put back on the list" (`undoBookingNoShow`)
 * takes it back. What differs is the record: `turned_away_reason` says the desk
 * saw them and why, and the trail line says it in those words, so nobody reads
 * "did not arrive" about a person the desk stood in front of.
 *
 * **It touches no money**, for the reason `markBookingNoShow` does not: whether
 * the fare is moved, refunded or kept is a person's decision on the order. The
 * counter links to it.
 *
 * **It writes nothing to the arrival trail.** A turned-away diver was not
 * checked in, and the trail records check-ins.
 */
export type TurnAwayOutcome =
  | { ok: true; bookingId: string; tripId: string; personName: string; reason: TurnAwayReason }
  | {
      ok: false;
      reason: Exclude<TurnAwayGate, "eligible"> | "not_found" | "staff_not_found";
    };

/**
 * Record that the desk turned this diver away for `reason`, and free the seat.
 *
 * The gate runs against rows read under the seat's lock, and readiness is
 * re-read inside the same transaction: a door drawn on a blocked row ten
 * seconds ago is not evidence that the row is still blocked, or blocked for
 * that reason. A reason the re-read no longer shows is refused, never
 * rewritten.
 *
 * **What that does not promise**: the waiver,
 * card and payment writers take no lock on the booking, so a signature
 * committing between the readiness re-read and this commit can leave a reason
 * that was true when read and is stale a moment later ("waiver" on a seat
 * whose release just landed). It fails closed: the diver is off the list and
 * "Put back on the list" restores them. Locking every one of those writers for
 * this is not worth what it would cost them.
 *
 * The trail and the outcome name the **seat** (`seatName`): on a held seat,
 * the name it was booked under, never the matched person's.
 */
export async function turnBookingAway(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    reason: TurnAwayReason;
    recordedByPersonId: string;
    now?: Date;
  },
): Promise<TurnAwayOutcome> {
  const now = input.now ?? nowDate();
  const result = await db.transaction(async (tx): Promise<TurnAwayOutcome> => {
    // Any active staff member (H-20261015-who-may-turn-someone); a diver, a former staffer or another
    // shop's person is refused before anything is read.
    const recorder = await activeStaffRecorderId(tx, input.shopId, input.recordedByPersonId);
    if (!recorder) return { ok: false, reason: "staff_not_found" };

    const locked = await lockSeat(tx, input);
    if (!locked) return { ok: false, reason: "not_found" };
    const tripId = locked.departureId;
    const [seat] = await locked.seatRows(
      tx
        .select({
          id: bookings.id,
          status: bookings.status,
          tripId: tripsWithDeleted.id,
          tripStatus: tripsWithDeleted.status,
          startsAt: tripsWithDeleted.startsAt,
          personId: bookings.personId,
          fullName: peopleWithRemoved.fullName,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
          identityBookedAs: bookings.identityBookedAs,
        })
        .from(bookings)
        .innerJoin(
          tripsWithDeleted,
          and(eq(tripsWithDeleted.id, bookings.tripId), isNull(tripsWithDeleted.deletedAt)),
        )
        .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, tripId),
          ),
        )
        .limit(1),
      [bookings, peopleWithRemoved],
    );
    // Another shop's booking is simply not found: a staff surface must never
    // learn that a row it may not see exists.
    if (!seat) return { ok: false, reason: "not_found" };
    const personName = seatName(seat.fullName, seat);

    const readiness = await getBookingReadiness(tx as DbExecutor, input.shopId, seat.id);
    const gate = turnAwayGate({
      bookingStatus: seat.status,
      // The arrival trail, read under the seat's lock.
      checkedIn: isCheckedIn(
        seat.status,
        await standingArrivalStatus(tx, input.shopId, seat.tripId, seat.id),
      ),
      // Correct under the booking's `FOR UPDATE` for the reason
      // `markBookingNoShow` gives: the rail takes the same lock.
      onTheWater: await onTheWaterByRollCall(tx, input.shopId, seat.tripId, seat.id),
      tripStatus: seat.tripStatus,
      startsAt: seat.startsAt,
      now,
      // A lookup that found nothing fails closed: no blocker gives no reason.
      readiness: readiness ?? { status: "blocked", blockers: [{ code: "readiness_unavailable" }] },
      reason: input.reason,
    });
    if (gate !== "eligible") return { ok: false, reason: gate };

    // The seat is freed once: the status guard makes a second tap, or a
    // no-show landing first, update nothing.
    const [updated] = await tx
      .update(bookings)
      .set({
        status: "no_show",
        turnedAwayReason: input.reason,
        turnedAwayAt: now,
        offlineAssignmentGeneration: sql`${nextOfflineGeneration(bookings.offlineAssignmentGeneration)}`,
      })
      .where(and(eq(bookings.id, seat.id), seatHeld))
      .returning({ id: bookings.id });
    if (!updated) return { ok: false, reason: "already_marked" };
    await spendSightingsOfReleasedSeat(tx, input.shopId, seat.id, now);
    // A checkout opened before the release would charge for a seat the shop
    // may now sell (dde-3 #3).
    await expirePendingCheckoutsForBooking(tx, input.shopId, seat.id);

    await tx.insert(activityEventsAllAudiences).values({
      shopId: input.shopId,
      tripId: seat.tripId,
      bookingId: seat.id,
      // A roster line (`ROSTER_CHANGE_CODES`): the departure log prints it
      // once the boat was due out, and erasure reaches it by record.
      subjectPersonId: seat.personId,
      actorPersonId: recorder.id,
      code: "booking_turned_away",
      params: { actor: recorder.name, diver: personName, reason: input.reason },
      occurredAt: now,
    });
    return {
      ok: true,
      bookingId: seat.id,
      tripId: seat.tripId,
      personName,
      reason: input.reason,
    };
  });
  // A seat leaving the expected list is news for the crew walking to the boat.
  if (result.ok) await publishManifestEvent(db, input.shopId, result.tripId);
  return result;
}

/**
 * Which of these seats lead a party still on the books: the seats
 * `moveBooking` refuses with `leads_party`. The desk reads it for its
 * turned-away rows only, so their money line never names a move that will be
 * refused (layer 3 re-review, dde-3 #7).
 */
export async function partyLeadBookingIds(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Set<string>> {
  if (bookingIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ leadId: bookings.partyLeadBookingId })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        inArray(bookings.partyLeadBookingId, [...bookingIds]),
        seatNotCancelled,
      ),
    );
  return new Set(rows.flatMap((row) => (row.leadId ? [row.leadId] : [])));
}
