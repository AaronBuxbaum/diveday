import { and, asc, eq, inArray } from "drizzle-orm";
import type { LockConfig, LockStrength } from "drizzle-orm/pg-core";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { bookings, includingDeleted, tripsWithDeleted } from "@/db/schema";

/**
 * **Every update lock on `bookings` is taken here** (the `seatLock` lint rule); share locks are not.
 * The departure, then the seat (`lockSeat`, `holdDeparturesOfSeats`): the one order every
 * writer that touches both takes (`seat-lock-order` and `call-off-meets-seat`.postgres.test.ts).
 */
type LockableSeatQuery<Locked> = { for(strength: LockStrength, config?: LockConfig): Locked };

type SeatRowLock = { strength?: "update" | "no key update"; of?: LockConfig["of"]; noWait?: true };

export function lockSeatRows<Locked>(
  query: LockableSeatQuery<Locked>,
  lock: SeatRowLock = {},
): Locked {
  const { strength = "update", of, noWait } = lock;
  const config: LockConfig = noWait ? { of, noWait } : { of };
  return query.for(strength, of || noWait ? config : undefined);
}

type SeatRowsUnderDeparture = <Locked>(
  query: LockableSeatQuery<Locked>,
  of?: LockConfig["of"],
) => Locked;

const seatRowsUnderDeparture: SeatRowsUnderDeparture = (query, of) => lockSeatRows(query, { of });

// no-shop-ok: a lock or write wrapper that returns no row
export async function lockDeparture<Locked>(
  tx: DbExecutor,
  departure: LockableSeatQuery<Locked>,
): Promise<{ rows: Awaited<Locked>; seatRows: SeatRowsUnderDeparture }> {
  await boundLockWaits(tx);
  const rows = await departure.for("no key update", { of: tripsWithDeleted });
  return { rows, seatRows: seatRowsUnderDeparture };
}

/**
 * `for no key update` on the departure: it serializes every seat writer and
 * trip edit, but not the `KEY SHARE` a roll-call insert takes on the trip for
 * its foreign key while it holds the booking. `moveBooking` can put the seat on
 * another boat while this waits, so it is asked again under the lock.
 */
export async function lockSeat(
  tx: DbExecutor,
  seat: { shopId: string; bookingId: string },
): Promise<{ departureId: string; seatRows: SeatRowsUnderDeparture } | null> {
  const seatDeparture = async () => {
    const [row] = await tx
      .select({ tripId: bookings.tripId })
      .from(bookings)
      .where(and(eq(bookings.id, seat.bookingId), eq(bookings.shopId, seat.shopId)))
      .limit(1);
    return row?.tripId;
  };
  const departureId = await seatDeparture();
  if (!departureId) return null;
  const departure = await lockDeparture(
    tx,
    tx
      .select({ id: tripsWithDeleted.id })
      .from(includingDeleted(tripsWithDeleted))
      .where(and(eq(tripsWithDeleted.id, departureId), eq(tripsWithDeleted.shopId, seat.shopId)))
      .limit(1),
  );
  if (departure.rows.length === 0 || (await seatDeparture()) !== departureId) return null;
  return { departureId, seatRows: departure.seatRows };
}

export async function holdDeparturesOfSeats(
  tx: AppTransaction,
  { shopId, bookingIds }: { shopId: string; bookingIds: string[] },
): Promise<SeatRowsUnderDeparture> {
  const departures = tx
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), inArray(bookings.id, bookingIds)));
  await tx
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(eq(tripsWithDeleted.shopId, shopId), inArray(tripsWithDeleted.id, departures)))
    .orderBy(asc(tripsWithDeleted.id))
    .for("key share");
  return seatRowsUnderDeparture;
}

// no-shop-ok: a lock or write wrapper that returns no row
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
