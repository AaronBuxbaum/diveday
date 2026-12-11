import { and, asc, eq, inArray } from "drizzle-orm";
import type { LockConfig, LockStrength } from "drizzle-orm/pg-core";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { bookings, includingDeleted, tripsWithDeleted } from "@/db/schema";

/**
 * **Every update lock on `bookings` is taken here** (the `seatLock` lint rule); share locks are not.
 * `lockSeat` takes the departure, then the seat: the one order every writer
 * that touches both takes (`seat-lock-order.postgres.test.ts`).
 */
type LockableSeatQuery = { for(strength: LockStrength, config?: LockConfig): unknown };

type SeatRowLock = { strength?: "update" | "no key update"; of?: LockConfig["of"]; noWait?: true };

export function lockSeatRows<Query extends LockableSeatQuery>(
  query: Query,
  lock: SeatRowLock = {},
): ReturnType<Query["for"]> {
  const { strength = "update", of, noWait } = lock;
  const config: LockConfig = noWait ? { of, noWait } : { of };
  return query.for(strength, of || noWait ? config : undefined) as ReturnType<Query["for"]>;
}

type SeatRowsUnderDeparture = <Query extends LockableSeatQuery>(
  query: Query,
  of?: LockConfig["of"],
) => ReturnType<Query["for"]>;

const seatRowsUnderDeparture: SeatRowsUnderDeparture = (query, of) => lockSeatRows(query, { of });

export async function lockDeparture<Query extends LockableSeatQuery>(
  tx: DbExecutor,
  departure: Query,
): Promise<{ rows: Awaited<ReturnType<Query["for"]>>; seatRows: SeatRowsUnderDeparture }> {
  await boundLockWaits(tx);
  const rows = await (departure.for("no key update", { of: tripsWithDeleted }) as ReturnType<
    Query["for"]
  >);
  return { rows, seatRows: seatRowsUnderDeparture };
}

/**
 * `for no key update` on the departure: it serializes every seat writer and
 * trip edit, but not the `KEY SHARE` a roll-call insert takes on the trip for
 * its foreign key while it holds the booking. A booking never changes
 * departure, so the unlocked read of which one it is on is stable.
 */
export async function lockSeat(
  tx: DbExecutor,
  seat: { shopId: string; bookingId: string },
): Promise<{ departureId: string; seatRows: SeatRowsUnderDeparture } | null> {
  const [row] = await tx
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .where(and(eq(bookings.id, seat.bookingId), eq(bookings.shopId, seat.shopId)))
    .limit(1);
  if (!row) return null;
  const departure = await lockDeparture(
    tx,
    tx
      .select({ id: tripsWithDeleted.id })
      .from(includingDeleted(tripsWithDeleted))
      .where(and(eq(tripsWithDeleted.id, row.tripId), eq(tripsWithDeleted.shopId, seat.shopId)))
      .limit(1),
  );
  const [trip] = departure.rows;
  return trip ? { departureId: trip.id, seatRows: departure.seatRows } : null;
}

export async function lockSeatsInOrder(tx: AppTransaction, bookingIds: string[]): Promise<void> {
  if (bookingIds.length === 0) return;
  await boundLockWaits(tx);
  await lockSeatRows(
    tx
      .select({ id: bookings.id })
      .from(bookings)
      .where(inArray(bookings.id, bookingIds))
      .orderBy(asc(bookings.id)),
  );
}
