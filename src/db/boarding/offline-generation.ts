import { and, eq, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";

/**
 * A generation is a fingerprint of one state of a meeting or seat, not a counter: `next_offline_generation`
 * steps at random across the whole range, so a database restored to an earlier instant does not hand a
 * lost edit's number to a different one. Equality is the only comparison made on it.
 * Triggers draw the next one when `bookings` changes status, person or departure, and when `trips`
 * changes status, start, end or boat. Meeting days are rows of their own, so a writer advances those.
 */

export async function advanceMeetingGeneration(
  tx: DbExecutor,
  { shopId, tripId }: { shopId: string; tripId: string },
) {
  await tx
    .update(tripsWithDeleted)
    .set({
      offlineMeetingGeneration: sql`next_offline_generation(${tripsWithDeleted.offlineMeetingGeneration})`,
    })
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)));
}

/**
 * A status write that leaves the seat's number as it was. The rail takes a released seat back
 * because a mark counted its diver aboard; that mark is stored under the number, so a new one would
 * drop the person it counted. The caller holds the seat's lock, so nobody sees the number between.
 */
export async function keepingSeatGeneration<T>(
  tx: DbExecutor,
  { shopId, bookingId }: { shopId: string; bookingId: string },
  write: () => Promise<T>,
): Promise<T> {
  const seat = and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId));
  const held = firstRow(
    await tx
      .select({ offlineAssignmentGeneration: bookings.offlineAssignmentGeneration })
      .from(bookings)
      .where(seat),
    "the locked seat",
  );
  const written = await write();
  await tx.update(bookings).set(held).where(seat);
  return written;
}
