import { and, count, eq, gte, inArray, isNotNull, isNull, lt, ne, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { activityEvents, bookings, tripsWithDeleted } from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";

/**
 * The seats the month lost (glossary "Late cancel").
 * - No-show: a released seat marked "Not here"; a turned-away diver (`turned_away_at`) is a safety call and stays out.
 * - Late cancel: a diver's own cancel inside `cancellation_window_hours`; no window, no "late".
 * Departures by their own start, rehearsals and deleted ones out. A figure, never a gate or fee.
 */
export type SeatsGivenUp = { noShows: number; lateCancels: number };

const DIVER_CANCEL_CODES = [
  "seat_self_cancelled",
  "seat_self_refunded",
  "seat_holder_cancelled",
  "seat_holder_refunded",
  "party_seat_self_cancelled",
  "party_seat_self_refunded",
] as const;

export async function seatsGivenUpInWindow(
  db: DbExecutor,
  shopId: string,
  window: { startUtc: Date; endUtc: Date },
): Promise<SeatsGivenUp> {
  const inWindow = and(
    eq(tripsWithDeleted.shopId, shopId),
    ne(tripsWithDeleted.status, "cancelled"),
    gte(tripsWithDeleted.startsAt, window.startUtc),
    lt(tripsWithDeleted.startsAt, window.endUtc),
    notRehearsal(tripsWithDeleted),
  );
  const [noShowRows, lateRows] = await queryAll(db, [
    () =>
      db
        .select({ seats: count(bookings.id) })
        .from(bookings)
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shopId),
            eq(bookings.status, "no_show"),
            isNull(bookings.turnedAwayAt),
            isNull(tripsWithDeleted.deletedAt),
            inWindow,
          ),
        ),
    () =>
      db
        .select({ seats: count(activityEvents.id) })
        .from(activityEvents)

        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, activityEvents.tripId))
        .where(
          and(
            eq(activityEvents.shopId, shopId),
            inArray(activityEvents.code, [...DIVER_CANCEL_CODES]),
            isNotNull(tripsWithDeleted.cancellationWindowHours),
            sql`${activityEvents.occurredAt} > ${tripsWithDeleted.startsAt} - make_interval(hours => ${tripsWithDeleted.cancellationWindowHours})`,
            isNull(tripsWithDeleted.deletedAt),
            inWindow,
          ),
        ),
  ]);
  return {
    noShows: Number(noShowRows[0]?.seats ?? 0),
    lateCancels: Number(lateRows[0]?.seats ?? 0),
  };
}
