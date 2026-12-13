import { and, asc, count, countDistinct, eq, gte, inArray, isNull, lt, ne } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import {
  bookings,
  includingDeleted,
  tripAssignments,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema/index";
import { notRehearsal } from "@/db/trips/trips";
import type { ReportTrip } from "./rules";
import { ACTIVE_BOOKING_STATUSES } from "./store";

/** How many trips the "Trips this month" table shows per page. */
const REPORT_TRIPS_PAGE_SIZE = PAGE_SIZE.list;

export type MonthlyReportTripPage = {
  trips: ReportTrip[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * The month's trips, one page at a time (ordered by departure, then id for a
 * stable tiebreak) — the "Trips this month" table's own display slice.
 * `getMonthlyReport`'s `trips` array stays unbounded on purpose:
 * `summarizeMonth`'s totals (seat fill, waiver completion, at-capacity count)
 * have to see every trip in the month, not just the page a viewer happens to
 * be looking at, so a shop with a busy month costs the table one page, not
 * the headline numbers going quietly wrong.
 *
 * Offset-paged, like every other paged staff list. It was a forward-only
 * keyset cursor with no way back a page and no count to state
 * (ADR 20260803-one-pagination-model).
 */
export async function pagedMonthlyReportTrips(
  db: DbExecutor,
  shopId: string,
  startUtc: Date,
  endUtc: Date,
  options: { page?: number; limit?: number } = {},
): Promise<MonthlyReportTripPage> {
  const inWindow = and(
    eq(tripsWithDeleted.shopId, shopId),
    ne(tripsWithDeleted.status, "cancelled"),
    notRehearsal(tripsWithDeleted),
    gte(tripsWithDeleted.startsAt, startUtc),
    lt(tripsWithDeleted.startsAt, endUtc),
  );

  const paged = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? REPORT_TRIPS_PAGE_SIZE,
    countRows: async () => {
      // Counted off `trips` alone. The row query below groups over a booking
      // join, so counting *its* rows would need a distinct — the window itself
      // is the honest denominator either way.
      const [counted] = await db
        .select({ total: count() })
        .from(tripsWithDeleted)
        .where(and(inWindow, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)));
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({
          tripId: tripsWithDeleted.id,
          title: tripsWithDeleted.title,
          startsAt: tripsWithDeleted.startsAt,
          capacity: tripsWithDeleted.capacity,
          activeBookings: count(bookings.id),
        })
        .from(tripsWithDeleted)
        .leftJoin(
          bookings,
          and(
            eq(bookings.tripId, tripsWithDeleted.id),
            eq(bookings.shopId, shopId),
            inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
          ),
        )
        .where(and(inWindow, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)))
        .groupBy(
          tripsWithDeleted.id,
          tripsWithDeleted.title,
          tripsWithDeleted.startsAt,
          tripsWithDeleted.capacity,
        )
        .orderBy(
          asc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        )
        .limit(limit)
        .offset(offset),
  });

  const pageRows = paged.rows;
  const tripIds = pageRows.map((row) => row.tripId);

  const waiverRows = tripIds.length
    ? await db
        .select({
          tripId: tripsWithDeleted.id,
          waiverComplete: countDistinct(bookings.id),
        })
        .from(tripsWithDeleted)
        .innerJoin(
          bookings,
          and(
            eq(bookings.tripId, tripsWithDeleted.id),
            eq(bookings.shopId, shopId),
            inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
          ),
        )
        .innerJoin(
          waiverRecords,
          and(
            eq(waiverRecords.personId, bookings.personId),
            eq(waiverRecords.shopId, shopId),
            eq(waiverRecords.status, "completed"),
            isNull(waiverRecords.supersededAt),
          ),
        )
        .where(
          and(
            and(inArray(tripsWithDeleted.id, tripIds), notRehearsal(tripsWithDeleted)),
            isNull(tripsWithDeleted.deletedAt),
          ),
        )
        .groupBy(tripsWithDeleted.id)
    : [];
  const waiverByTrip = new Map(waiverRows.map((row) => [row.tripId, Number(row.waiverComplete)]));

  const reportTrips: ReportTrip[] = pageRows.map((row) => ({
    tripId: row.tripId,
    title: row.title,
    startsAt: row.startsAt,
    capacity: row.capacity,
    activeBookings: Number(row.activeBookings),
    waiverComplete: waiverByTrip.get(row.tripId) ?? 0,
  }));

  return {
    trips: reportTrips,
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}

/**
 * How many crew were assigned to each of these trips — the number only, never
 * a cost. DiveDay does not know what a shop pays anybody, so a thin departure
 * that sailed with a full crew is visible here as a fact about staffing, not
 * an inference about money. One batched query rather than one
 * per row, the same shape `courseCrewCountsByTrip` (src/db/training/course-crew-counts.ts) uses for
 * the identical N+1 reason.
 *
 * `trip_assignments` carries no `shop_id` of its own (CR-007) — proven here by
 * joining through `trips`, filtered to `tripIds`, which the caller has already
 * scoped to this shop's own report window.
 */
export async function crewCountsByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, number>> {
  if (tripIds.length === 0) return new Map();
  const rows = await db
    .select({ tripId: tripAssignments.tripId, crewCount: countDistinct(tripAssignments.personId) })
    .from(tripAssignments)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, tripAssignments.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    // diveday:allow-rehearsal: `tripIds` is the caller's, already the board's.
    .where(inArray(tripAssignments.tripId, tripIds))
    .groupBy(tripAssignments.tripId);
  return new Map(rows.map((row) => [row.tripId, Number(row.crewCount)]));
}
