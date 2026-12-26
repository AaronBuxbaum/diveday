import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { decodeCursor, encodeCursor } from "@/db/platform/cursor";
import { offsetPage } from "@/db/platform/paging";
import { bookings, courses, diveSites, tripScheduleDays, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import { tripPrimarySiteId } from "./trip-primary-site";
import { notRehearsal } from "./trips-live";
import {
  boardCourseColumns,
  boardDiveSiteColumns,
  bookedDiversCount,
  type TripWithBookedCount,
  takenSeatJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
  tripRosterDivers,
  tripRosterSize,
  tripSellableSeatsSql,
  withSellableCapacity,
} from "./trips-queries";

/**
 * One keyset page of the schedule, on the diver agenda and the staff board
 * alike. Two weeks of a busy shop's diving, roughly — small enough that both
 * pages read in a couple of screens and the "Show later departures" pager
 * does its job, instead of a 20-row window tall enough that the pager was
 * nearly decorative (the pages screenshotted at ~5,000px).
 *
 * **Deliberately not a `PAGE_SIZE` tier** (`./paging.ts`). Those
 * count *records* in an offset list that can say "page 4 of 7"; this counts
 * **days** in a keyset stream with no end to number, which is the one earned
 * exception ADR 20260803-one-pagination-model already carves out. Fourteen is
 * two weeks, not twenty of anything.
 */
export const SCHEDULE_PAGE_SIZE = 14;

/**
 * What "an upcoming departure a page may show" means, in one place.
 *
 * Both the keyset reader below and the offset reader after it build their
 * `where` from this, so a filter can never mean one thing to the schedule
 * board and another to the booking picker — and, in the offset case, one thing
 * to the rows and another to the count that pages them.
 */
function upcomingTripScope(
  shopIds: readonly string[],
  bounds: {
    from: Date;
    monthEnd?: Date;
    tripType?: "fun_dive" | "course";
    publicOnly?: boolean;
    /**
     * One of the shop's own words for a kind of day (ADR
     * 20260904-reef-all-the-way-down, decision 2). Applied **here**, in SQL,
     * rather than over the fetched page: this list is keyset-paged at fourteen
     * rows, so an in-memory narrowing yields short and empty pages and a
     * "Show later" that promises rows it cannot deliver.
     */
    lensId?: string;
    /**
     * Upcoming by **meeting day**: a departure whose first day has
     * begun is still upcoming while one of its later days is ahead or still
     * running (a day after the first that has not ended), so day two of a course
     * is on the page all through day two, and a course on two Saturdays is
     * not on the water for the fortnight between. Off for the diver pages and
     * the board, which list a departure by when it leaves.
     */
    byMeetingDay?: boolean;
    /** Just this departure, if it is still on the board: how the shop's pick is read back. */
    tripId?: string;
    /** Leave out a departure on a conditions hold: its bookings are paused for the crew's call. */
    notHeld?: boolean;
  },
) {
  return and(
    inArray(tripsWithDeleted.shopId, [...shopIds]),
    bounds.tripId ? eq(tripsWithDeleted.id, bounds.tripId) : undefined,
    eq(tripsWithDeleted.status, "scheduled"),
    bounds.publicOnly ? eq(tripsWithDeleted.isPrivate, false) : undefined,
    bounds.notHeld ? eq(tripsWithDeleted.conditionsHold, false) : undefined,
    bounds.byMeetingDay
      ? or(
          gte(tripsWithDeleted.startsAt, bounds.from),
          sql`exists (select 1 from ${tripScheduleDays} where ${tripScheduleDays.tripId} = ${tripsWithDeleted.id} and (${tripScheduleDays.startsAt} >= ${bounds.from} or (${tripScheduleDays.dayNumber} > 1 and ${tripScheduleDays.endsAt} >= ${bounds.from})))`,
        )
      : gte(tripsWithDeleted.startsAt, bounds.from),
    bounds.monthEnd ? lt(tripsWithDeleted.startsAt, bounds.monthEnd) : undefined,
    bounds.tripType === "fun_dive" ? isNull(tripsWithDeleted.courseId) : undefined,
    bounds.tripType === "course" ? isNotNull(tripsWithDeleted.courseId) : undefined,
    bounds.lensId ? eq(tripsWithDeleted.lensId, bounds.lensId) : undefined,
  );
}

/**
 * "At least one seat left", as a `having` over the same booking join the row
 * query counts with. `trips.capacity` is legal here despite grouping only by
 * `trips.id`: the id is the primary key, so Postgres treats every other column
 * of the row as functionally dependent on it.
 */
export function hasSpaceHaving(hasSpace: boolean | undefined) {
  return hasSpace
    ? sql`count(${bookings.id}) < ${tripSellableSeatsSql(tripsWithDeleted)}`
    : undefined;
}

/**
 * The schedule page's list, one keyset page at a time (ordered by departure,
 * then title, then id for a stable tiebreak). `upcomingTripsWithCounts` stays for callers
 * that genuinely need every upcoming trip in memory; the page never should —
 * a busy shop's board grows without bound.
 *
 * `monthStart`/`monthEnd` bound the page to a single shop-local month — the
 * diver calendar passes both when it's on an explicit `?month=` so the list
 * below it shows the same month instead of drifting back to "next N trips
 * from now" (the calendar/list desync this closes).
 */
export async function pagedUpcomingTripsWithCounts(
  db: AppDb,
  shopId: string,
  options: {
    cursor?: string;
    /**
     * The page *before* this cursor instead of the one after it: the same
     * (start, title, id) key read in reverse, so Back needs no history in the
     * URL. Wins over `cursor` when both are given.
     */
    before?: string;
    limit?: number;
    now?: Date;
    monthStart?: Date;
    monthEnd?: Date;
    /** Only trips with at least one open seat (booked < capacity). */
    hasSpace?: boolean;
    minSeats?: number;
    /** Optional schedule floor, such as the start of the shop-local day. */
    from?: Date;
    /** "fun_dive" for no linked course, "course" for a course session. */
    tripType?: "fun_dive" | "course";
    /** Hide private charters/sessions (e.g. for public storefront schedule). */
    publicOnly?: boolean;
    /** Only departures wearing this one of the shop's own words for a kind of day. */
    lensId?: string;
    /** Upcoming by meeting day, not by first departure (see `upcomingTripScope`). */
    byMeetingDay?: boolean;
    /** Just this departure, if it is still on the board (see `upcomingTripScope`). */
    tripId?: string;
    notHeld?: boolean;
  } = {},
): Promise<{
  trips: TripWithBookedCount[];
  nextCursor: string | null;
  /** The cursor that opens the page before this one; null on the first page. */
  prevCursor: string | null;
}> {
  const now = options.now ?? nowDate();
  const limit = options.limit ?? SCHEDULE_PAGE_SIZE;
  const before = decodeCursor(options.before);
  const after = before ? null : decodeCursor(options.cursor);
  const afterDate = after ? new Date(after[0]) : null;
  const beforeDate = before ? new Date(before[0]) : null;
  const nowWithBuffer = new Date(now.getTime() - DEPARTURE_BUFFER_MS);
  const floor = options.from ?? nowWithBuffer;
  const lowerBound = options.monthStart && options.monthStart > floor ? options.monthStart : floor;

  const order = before
    ? [desc(tripsWithDeleted.startsAt), desc(tripsWithDeleted.title), desc(tripsWithDeleted.id)]
    : [asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id)];
  // The keyset cursor carries all three keys (`src/db/platform/cursor.ts`),
  // so this filter resumes exactly after (or, reading back, exactly
  // before) the row the cursor names.
  const pageScope = and(
    upcomingTripScope([shopId], { ...options, from: lowerBound }),
    afterDate && after && !Number.isNaN(afterDate.getTime())
      ? or(
          gt(tripsWithDeleted.startsAt, afterDate),
          and(eq(tripsWithDeleted.startsAt, afterDate), gt(tripsWithDeleted.title, after[1])),
          and(
            eq(tripsWithDeleted.startsAt, afterDate),
            eq(tripsWithDeleted.title, after[1]),
            gt(tripsWithDeleted.id, after[2]),
          ),
        )
      : undefined,
    beforeDate && before && !Number.isNaN(beforeDate.getTime())
      ? or(
          lt(tripsWithDeleted.startsAt, beforeDate),
          and(eq(tripsWithDeleted.startsAt, beforeDate), lt(tripsWithDeleted.title, before[1])),
          and(
            eq(tripsWithDeleted.startsAt, beforeDate),
            eq(tripsWithDeleted.title, before[1]),
            lt(tripsWithDeleted.id, before[2]),
          ),
        )
      : undefined,
  );

  // On the public schedule and its embeds, with no seat filter, the page's rows
  // do not depend on the counts, so pick the page's ids in a subquery and count
  // seats for those rows only: a shop with a recurring series materialises months
  // of departures, and counting every one of them to show fifteen was the cost
  //. It is one statement, so the page waits no extra round trip. A
  // seat filter needs the count to decide which rows qualify, and a staff read of
  // a small window is cheaper without the subquery, so both keep the one-step read.
  const countsDecidePage = Boolean(options.minSeats || options.hasSpace || !options.publicOnly);
  const pageIds = countsDecidePage
    ? null
    : db
        .select({ id: tripsWithDeleted.id })
        .from(tripsWithDeleted)
        .where(and(isNull(tripsWithDeleted.deletedAt), pageScope))
        .orderBy(...order)
        .limit(limit + 1);

  const rows = await db
    .select({
      trip: tripsWithDeleted,
      course: boardCourseColumns,
      diveSite: boardDiveSiteColumns,
      booked: count(bookings.id),
      rosterSize: tripRosterSize(tripsWithDeleted),
      rosterDivers: tripRosterDivers(tripsWithDeleted),
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
    })
    .from(tripsWithDeleted)
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)))
    .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, now))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        pageIds ? inArray(tripsWithDeleted.id, pageIds) : pageScope,
      ),
    )
    .groupBy(tripsWithDeleted.id, courses.id, diveSites.id)
    .having(
      options.minSeats
        ? sql`count(${bookings.id}) + ${options.minSeats} <= ${tripSellableSeatsSql(tripsWithDeleted)}
            and (${tripsWithDeleted.snorkelerPriceCents} is not null or ${tripsWithDeleted.riderPriceCents} is not null
              or ${tripsWithDeleted.diverCapacity} is null
              or ${bookedDiversCount()} + ${options.minSeats} <= ${tripsWithDeleted.diverCapacity})`
        : hasSpaceHaving(options.hasSpace),
    )
    .orderBy(...order)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const kept = rows.slice(0, limit);
  // A backward read arrives newest-first; the page always reads oldest-first.
  const ordered = before ? kept.reverse() : kept;
  const page = ordered.map(
    ({
      trip,
      course,
      diveSite,
      booked,
      rosterSize,
      rosterDivers,
      certifiedPassengers,
      boatCapacity,
      assignedCrewCount,
    }) => ({
      ...withSellableCapacity(trip, certifiedPassengers, boatCapacity, assignedCrewCount),
      course,
      diveSite,
      booked,
      rosterSize,
      rosterDivers,
    }),
  );
  const first = page.at(0);
  const last = page.at(-1);
  const cursorOf = (trip: { startsAt: Date; title: string; id: string }) =>
    encodeCursor(trip.startsAt.toISOString(), trip.title, trip.id);
  return {
    trips: page,
    // Paging back stopped at a known row, so there is always a page after this one.
    nextCursor: last && (before || hasMore) ? cursorOf(last) : null,
    // Reading back: an extra row means there are earlier pages. Reading
    // forward from a cursor: the row before this page's first is what the
    // cursor left behind. The very first page has neither.
    prevCursor: first && (before ? hasMore : after) ? cursorOf(first) : null,
  };
}

// no-shop-ok: public or platform-wide: listed shops, the sitemap, the catalog, links no shop holds
export async function openPublicFunDives(
  db: AppDb,
  shopIds: readonly string[],
  window: { from: Date; to: Date },
): Promise<{ id: string; shopId: string; title: string; startsAt: Date; seatsLeft: number }[]> {
  const sellable = tripSellableSeatsSql(tripsWithDeleted);
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      shopId: tripsWithDeleted.shopId,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      sellable,
      booked: count(bookings.id),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, nowDate()))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        upcomingTripScope(shopIds, {
          from: window.from,
          monthEnd: window.to,
          tripType: "fun_dive",
          publicOnly: true,
          notHeld: true,
        }),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .having(hasSpaceHaving(true))
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  return rows.map(({ sellable: seats, booked, ...trip }) => ({
    ...trip,
    seatsLeft: Math.max(0, seats - booked),
  }));
}

export type UpcomingTripOffsetPage = {
  trips: TripWithBookedCount[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * The same upcoming-departure list as {@link pagedUpcomingTripsWithCounts},
 * offset-paged — for a surface that is *picking one departure* rather than
 * walking the season forward.
 *
 * The schedule board keeps its cursor stack on purpose: it reads a stream with
 * no end to count, and "Show earlier"/"Show later" name a direction in time
 * (ADR 20260803-one-pagination-model). The add-booking picker is the opposite
 * shape. It has a filter (`hasSpace`) and a question with an answer — "which
 * Saturday?" — and it used to show the first 24 and then say *go look at the
 * board*, the last surface where staff met that instead of "page 2 of 4".
 *
 * The count runs over the grouped, `having`-filtered set as a subquery rather
 * than over `trips` directly. Counting the base table would ignore `hasSpace`
 * and promise pages made entirely of sold-out departures the rows below can
 * never contain.
 */
export async function offsetUpcomingTripsWithCounts(
  db: AppDb,
  shopId: string,
  options: {
    page?: number;
    limit?: number;
    now?: Date;
    monthEnd?: Date;
    /** Only trips with at least one open seat (booked < capacity). */
    hasSpace?: boolean;
    /** Exclude departures where this diver already has a booking that cannot be reactivated. */
    excludeBookedForPersonId?: string;
    /** Keep the schedule reader's one-hour late-departure grace. */
    includeDepartureBuffer?: boolean;
    /** "fun_dive" for no linked course, "course" for a course session. */
    tripType?: "fun_dive" | "course";
    /**
     * Only what a diver could be told about: no private charter and no
     * rehearsal (ADR 20261012-rehearsal-departures). For a read that leaves
     * the shop, such as the facts a reply draft quotes.
     */
    outward?: boolean;
  } = {},
): Promise<UpcomingTripOffsetPage> {
  const now = options.now ?? nowDate();
  const existingBooking = alias(bookings, "picker_existing_booking");
  const scope = and(
    upcomingTripScope([shopId], {
      from: options.includeDepartureBuffer ? new Date(now.getTime() - DEPARTURE_BUFFER_MS) : now,
      monthEnd: options.monthEnd,
      tripType: options.tripType,
      publicOnly: options.outward,
    }),
    options.outward ? notRehearsal(tripsWithDeleted) : undefined,
    // Applied before LIMIT, to both rows and count. A cancelled booking and a
    // future no-show can be reactivated (`rowCanBeReactivated`);
    // the booking transaction still rechecks that lifecycle and every gate.
    options.excludeBookedForPersonId
      ? notExists(
          db
            .select({ id: existingBooking.id })
            .from(existingBooking)
            .where(
              and(
                eq(existingBooking.shopId, shopId),
                eq(existingBooking.tripId, tripsWithDeleted.id),
                eq(existingBooking.personId, options.excludeBookedForPersonId),
                ne(existingBooking.status, "cancelled"),
                or(
                  ne(existingBooking.status, "no_show"),
                  lte(tripsWithDeleted.startsAt, nowDate()),
                ),
              ),
            ),
        )
      : undefined,
  );
  const having = hasSpaceHaving(options.hasSpace);

  const paged = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? SCHEDULE_PAGE_SIZE,
    countRows: async () => {
      const matching = db
        .select({ id: tripsWithDeleted.id })
        .from(tripsWithDeleted)
        .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, now))
        .where(and(scope, isNull(tripsWithDeleted.deletedAt)))
        .groupBy(tripsWithDeleted.id)
        .having(having)
        .as("matching_trips");
      const [counted] = await db.select({ total: count() }).from(matching);
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({
          trip: tripsWithDeleted,
          course: boardCourseColumns,
          diveSite: boardDiveSiteColumns,
          booked: count(bookings.id),
          rosterSize: tripRosterSize(tripsWithDeleted),
          rosterDivers: tripRosterDivers(tripsWithDeleted),
          certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
          boatCapacity: tripBoatCapacity(tripsWithDeleted),
          assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
        })
        .from(tripsWithDeleted)
        .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
        .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)))
        .leftJoin(bookings, takenSeatJoin(tripsWithDeleted, now))
        .where(and(scope, isNull(tripsWithDeleted.deletedAt)))
        .groupBy(tripsWithDeleted.id, courses.id, diveSites.id)
        .having(having)
        .orderBy(
          asc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        )
        .limit(limit)
        .offset(offset),
  });

  return {
    trips: paged.rows.map(
      ({
        trip,
        course,
        diveSite,
        booked,
        rosterSize,
        rosterDivers,
        certifiedPassengers,
        boatCapacity,
        assignedCrewCount,
      }) => ({
        ...withSellableCapacity(trip, certifiedPassengers, boatCapacity, assignedCrewCount),
        course,
        diveSite,
        booked,
        rosterSize,
        rosterDivers,
      }),
    ),
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}
