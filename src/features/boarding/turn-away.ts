import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { onTheWaterByRollCall } from "@/db/boarding/manifests";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { spendOpenSightingsOfSeat } from "@/db/boarding/open-sightings";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { lockSeat } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { expirePendingCheckoutsForBooking } from "@/db/money/checkouts";
import { recordActivityRow } from "@/db/platform/operations";
import { bookings, includingRemoved, peopleWithRemoved, tripsWithDeleted } from "@/db/schema/index";
import { seatHeld, seatNotCancelled } from "@/db/trips/trips";
import { activeStaffRecorderId } from "@/features/boarding/no-show";
import { isCheckedIn } from "@/lib/boarding/presence";
import { type TurnAwayGate, type TurnAwayReason, turnAwayGate } from "@/lib/boarding/turn-away";
import { seatName } from "@/lib/bookings/held-seat";
import { nowDate } from "@/lib/time/clock";

/**
 * "Turned away" at the desk (H-20261015-who-may-turn-someone). The seat is released exactly as
 * `markBookingNoShow` does, so every no-show reader leaves the diver out; `turned_away_reason` says the desk
 * saw them and why. It touches no money and writes nothing to the arrival trail.
 */
export type TurnAwayOutcome =
  | { ok: true; bookingId: string; tripId: string; personName: string; reason: TurnAwayReason }
  | {
      ok: false;
      reason: Exclude<TurnAwayGate, "eligible"> | "not_found" | "staff_not_found";
    };

/**
 * The gate runs under the seat's lock and readiness is re-read; a reason the re-read no longer shows is
 * refused. The waiver, card and payment writers take no lock, so a reason can go stale a moment later;
 * that fails closed and "Put back on the list" restores the diver. The trail names the seat (`seatName`).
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
    // Any active staff member (H-20261015-who-may-turn-someone).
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
    // Not found, never "not yours".
    if (!seat) return { ok: false, reason: "not_found" };
    const personName = seatName(seat.fullName, seat);

    const readiness = await getBookingReadiness(tx as DbExecutor, input.shopId, seat.id);
    const gate = turnAwayGate({
      bookingStatus: seat.status,
      checkedIn: isCheckedIn(
        seat.status,
        await standingArrivalStatus(tx, {
          shopId: input.shopId,
          tripId: seat.tripId,
          bookingId: seat.id,
        }),
      ),
      // Correct under the booking's `FOR UPDATE`: the rail takes the same lock.
      onTheWater: await onTheWaterByRollCall(tx, {
        shopId: input.shopId,
        tripId: seat.tripId,
        bookingId: seat.id,
      }),
      tripStatus: seat.tripStatus,
      startsAt: seat.startsAt,
      now,
      // Nothing found fails closed.
      readiness: readiness ?? { status: "blocked", blockers: [{ code: "readiness_unavailable" }] },
      reason: input.reason,
    });
    if (gate !== "eligible") return { ok: false, reason: gate };

    // The status guard makes a second tap, or a no-show landing first, update nothing.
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
    await spendOpenSightingsOfSeat(tx, input.shopId, seat.id, now);
    // A checkout opened before the release would charge for a seat the shop may sell.
    await expirePendingCheckoutsForBooking(tx, input.shopId, seat.id);

    await recordActivityRow(tx, {
      shopId: input.shopId,
      tripId: seat.tripId,
      bookingId: seat.id,
      // A roster line (`ROSTER_CHANGE_CODES`); erasure reaches it by record.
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
  if (result.ok) await publishManifestEvent(db, input.shopId, result.tripId);
  return result;
}

/** The seats `moveBooking` refuses with `leads_party`, so the desk's money line never names a refused move. */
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
