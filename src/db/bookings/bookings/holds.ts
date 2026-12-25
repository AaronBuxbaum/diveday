import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { freshEachTurn } from "@/db/platform/query-helpers";
import { bookings, includingDeleted, tripsWithDeleted } from "@/db/schema";
import { seatHeld } from "@/db/trips/trips-queries";
import { nowDate } from "@/lib/time/clock";
import { cancelBookingRow } from "./cancel";

/** The caller holds the departure lock; every expiry also locks the seat before reading payment. */
export async function expireGroupHoldsOnTrip(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  now: Date,
) {
  const candidates = await tx
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatHeld,
        lte(bookings.groupHoldUntil, now),
      ),
    )
    .orderBy(asc(bookings.id));
  let expired = 0;
  for (const seat of candidates) {
    const outcome = await cancelBookingRow(tx, {
      shopId,
      bookingId: seat.id,
      now,
      expireHold: true,
    });
    if (outcome.ok) expired++;
  }
  return expired;
}

/**
 * Hourly catch-up; new bookings also release due seats under their existing capacity lock.
 * Walks every due (shop, trip) pair in keyset pages, so a pair whose seats cannot cancel
 * never starves the pairs after it.
 */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function expireGroupHolds(
  db: AppDb,
  now: Date = nowDate(),
  pageSize = 200,
): Promise<number> {
  let expired = 0;
  let after: { shopId: string; tripId: string } | undefined;
  for (;;) {
    const due: { shopId: string; tripId: string }[] = await freshEachTurn(
      db
        .selectDistinct({ shopId: bookings.shopId, tripId: bookings.tripId })
        .from(bookings)
        .where(
          and(
            seatHeld,
            lte(bookings.groupHoldUntil, now),
            after
              ? sql`(${bookings.shopId}, ${bookings.tripId}) > (${after.shopId}, ${after.tripId})`
              : undefined,
          ),
        )
        .orderBy(asc(bookings.shopId), asc(bookings.tripId))
        .limit(pageSize),
    );
    for (const trip of due) {
      expired += await db.transaction(async (tx) => {
        await boundLockWaits(tx);
        await tx
          .select({ id: tripsWithDeleted.id })
          .from(includingDeleted(tripsWithDeleted))
          .where(
            and(eq(tripsWithDeleted.shopId, trip.shopId), eq(tripsWithDeleted.id, trip.tripId)),
          )
          .for("no key update");
        return expireGroupHoldsOnTrip(tx, trip.shopId, trip.tripId, now);
      });
    }
    if (due.length < pageSize) return expired;
    after = due.at(-1);
  }
}
