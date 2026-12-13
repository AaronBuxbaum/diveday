import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  boardingObservations,
  boats,
  bookings,
  courses,
  diveSites,
  type TripRows,
  tripAssignments,
  tripDives,
  tripScheduleDays,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { SEAT_WAITING_CONFLICTS } from "@/lib/boarding/boarding-observations";
import type { SeatCounts } from "@/lib/bookings/participant-types";
import { sellableSeats } from "@/lib/safety/boat-safety";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds, shopDaysBounds } from "@/lib/time/zoned";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import {
  boatServiceWindow,
  firstHeldDayInWindow,
  HULL_NOT_IN_SHOP,
  hullHeldSpans,
  type ServiceWindow,
} from "@/lib/trips/service-window";
import {
  summarizeTripDiveSites,
  type TripDiveSiteRef,
  type TripDiveSiteSummary,
} from "@/lib/trips/trip-dives";

/**
 * Reading the board: the schedule lists, their aggregates, and the calendar
 * feeds — everything that answers "what is coming up" rather than "what is this
 * one departure".
 *
 * The paged reads are the ones to reach for. `pagedUpcomingTripsWithCounts`
 * keysets the board, because a busy shop's board grows without bound.
 */

/**
 * How many departures this shop has ever put on the board, cancelled or not.
 * One number with one caller in mind: the shop home's "you're bookable"
 * moment, which needs to know whether the trip that just landed is the
 * shop's first — the count right after a first creation equals exactly the
 * number just created (1, or the series size), and any earlier trip, even a
 * cancelled one, means the shop has had this moment already.
 */
export async function countShopTrips(db: DbExecutor, shopId: string): Promise<number> {
  const [row] = await db.select({ total: count() }).from(trips).where(eq(trips.shopId, shopId));
  return row?.total ?? 0;
}

/**
 * **The course and dive-site columns a board row carries**: every column except the wide ones no
 * schedule, picker
 * or board renders. The board's query groups and sorts every upcoming trip
 * before its `LIMIT`, so each wide column here was dragged through that work
 * for every departure in scope.
 *
 * - Course: `sourceTemplateSnapshot` (a full copy of the template), and the
 *   course page's long-form content — `overview`, `galleryPhotos`,
 *   `includes`, `excludes`, `scheduleDays`, `faqs`, `learningMaterials`.
 *   The course page reads those through its own reader.
 * - Dive site: `templateUpdateUndo`, the template-update undo payload only
 *   the site editor reads.
 *
 * The narrowing is in the type too: a board consumer that starts needing one
 * of these fails to compile rather than reading `undefined`.
 */
const {
  sourceTemplateSnapshot: _sourceTemplateSnapshot,
  overview: _overview,
  galleryPhotos: _galleryPhotos,
  includes: _includes,
  excludes: _excludes,
  scheduleDays: _scheduleDays,
  faqs: _faqs,
  learningMaterials: _learningMaterials,
  ...boardCourseColumnsRest
} = getTableColumns(courses);
export const boardCourseColumns = boardCourseColumnsRest;
const { templateUpdateUndo: _templateUpdateUndo, ...boardDiveSiteColumnsRest } =
  getTableColumns(diveSites);
export const boardDiveSiteColumns = boardDiveSiteColumnsRest;

/** A course as a board row carries it ({@link boardCourseColumns}). */
type BoardCourse = Omit<
  typeof courses.$inferSelect,
  | "sourceTemplateSnapshot"
  | "overview"
  | "galleryPhotos"
  | "includes"
  | "excludes"
  | "scheduleDays"
  | "faqs"
  | "learningMaterials"
>;
/** A dive site as a board row carries it ({@link boardDiveSiteColumns}). */
type BoardDiveSite = Omit<typeof diveSites.$inferSelect, "templateUpdateUndo">;

export type TripWithBookedCount = typeof tripsWithDeleted.$inferSelect & {
  booked: number;
  /** The boat's raw total-occupant capacity, including assigned crew places. */
  boatCapacity: number | null;
  /** Crew assignments on this trip, each reserving one boat occupant place. */
  assignedCrewCount: number;
  /**
   * The seats this departure may actually sell (H-20261009-certificate-caps-seats): `capacity`
   * capped at the boat's passenger certificate and total-occupant capacity
   * after assigned crew places (`sellableSeats`). Every seats-left read is
   * measured against this; `capacity` stays the passenger-place count the
   * details form edits.
   */
  sellableCapacity: number;
  /**
   * The divers among `booked` (ADR 20261007-participant-types): what the
   * divemaster ratio supervises. Capacity and headcount stay on `booked`.
   */
  bookedDivers: number;
  course: BoardCourse | null;
  diveSite: BoardDiveSite | null;
};

/** A shop-local day of scheduled staff departures, including private/rehearsal trips. */
export async function shopDayTripsWithCounts(
  db: DbExecutor,
  shopId: string,
  date: CalendarDate,
  timeZone: string,
  now: Date = nowDate(),
): Promise<{ id: string; booked: number }[]> {
  const { from, to } = shopDaysBounds(date, date, timeZone);
  const lowerBound = new Date(now.getTime() - DEPARTURE_BUFFER_MS);
  const startsAtFrom = from > lowerBound ? from : lowerBound;

  return db
    .select({ id: tripsWithDeleted.id, booked: count(bookings.id) })
    .from(tripsWithDeleted)
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        gte(tripsWithDeleted.startsAt, startsAtFrom),
        lt(tripsWithDeleted.startsAt, to),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
}

/**
 * Trip ids relevant to the offline-manifest auto-save window (see ADR
 * 20260726-shopwide-offline-manifest-priming): every scheduled trip that
 * hasn't ended yet and starts at or before `until`. Deliberately not
 * `startsAt >= now` like upcomingTripsWithCounts — a trip already underway
 * (departed, not yet ended) still needs its after-dive-checkpoint copy
 * auto-saved, which is exactly the scenario this feature exists to cover; a
 * lower-only bound would keep excluding it until someone opened its live
 * manifest by hand. Bounded by `until` in the query itself (not filtered
 * after fetching every future trip) since this is polled every five minutes
 * from every open staff tab.
 */
export async function listTripIdsInOfflineManifestWindow(
  db: AppDb,
  shopId: string,
  now: Date,
  until: Date,
): Promise<string[]> {
  const rows = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        gte(trips.endsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
        lte(trips.startsAt, until),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  return rows.map((row) => row.id);
}

/** One departure of the shop's own calendar day, as the paper day names it. */
export type ShopDayDeparture = {
  id: string;
  title: string;
  startsAt: Date;
};

/**
 * Every departure inside the shop's **own** calendar day containing `now`,
 * in clock order.
 *
 * The day is bracketed by `shopDayBounds`, so a shop in Key West gets the day
 * a captain there would name, not the UTC one a server happens to be in: at
 * 05:00 in Florida the UTC date has already rolled over, and a naive
 * instant-based window would print tomorrow's board on this morning's paper.
 *
 * Cancelled departures are excluded for the reason `todaysTrips` excludes them
 * in `src/features/day/today/closeout-reader.ts` — a boat that will not sail has nothing to hand a
 * captain — and the `trips` view keeps a deleted departure off the sheet the same
 * way it keeps it off every other read of `trips`.
 */
export async function listShopDayDepartures(
  db: DbExecutor,
  shopId: string,
  timeZone: string,
  now: Date = nowDate(),
): Promise<ShopDayDeparture[]> {
  const { from, to } = shopDayBounds(now, timeZone);
  // By meeting day: a course that meets on two Saturdays is on the
  // sheet on both and on none of the days between. The row carries the day's
  // own start; a departure with no day rows is read from `trips.starts_at`.
  const dayStart =
    sql<Date>`coalesce(${tripScheduleDays.startsAt}, ${tripsWithDeleted.startsAt})`.mapWith(
      tripScheduleDays.startsAt,
    );
  const rows = await db
    .select({ id: tripsWithDeleted.id, title: tripsWithDeleted.title, startsAt: dayStart })
    .from(tripsWithDeleted)
    .leftJoin(
      tripScheduleDays,
      and(
        eq(tripScheduleDays.tripId, tripsWithDeleted.id),
        gte(tripScheduleDays.startsAt, from),
        lt(tripScheduleDays.startsAt, to),
      ),
    )
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        or(
          isNotNull(tripScheduleDays.id),
          and(gte(tripsWithDeleted.startsAt, from), lt(tripsWithDeleted.startsAt, to)),
        ),
      ),
    )
    .orderBy(asc(dayStart), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
}

/**
 * The departure's boat's certificate passenger limit, as a scalar subquery on
 * the trip row: null with no boat or no certificate recorded. Scoped to the
 * trip's own shop, and a deleted boat's certificate still binds — the same
 * answer `boatCertifiedPassengers` gives one trip at a time. A subquery rather
 * than a join, so no grouped read has to add the boat to its `group by`.
 */
export const tripBoatCertifiedPassengers = (trip: TripRows) =>
  sql<
    number | null
  >`(select ${boats.certifiedPassengers} from ${boats} where ${boats.id} = ${trip.boatId} and ${boats.shopId} = ${trip.shopId})`;

/** The same subquery for total persons, crew included: never a seat ceiling. */
export const tripBoatCertifiedTotalPersons = (trip: TripRows) =>
  sql<
    number | null
  >`(select ${boats.certifiedTotalPersons} from ${boats} where ${boats.id} = ${trip.boatId} and ${boats.shopId} = ${trip.shopId})`;

/** Raw total occupants allowed aboard the assigned hull, or null without one. */
export const tripBoatCapacity = (trip: TripRows) =>
  sql<
    number | null
  >`(select ${boats.capacity} from ${boats} where ${boats.id} = ${trip.boatId} and ${boats.shopId} = ${trip.shopId})`;

/** Every assigned crew member reserves one occupant place, whether boarded yet or not. */
export const tripAssignedCrewCount = (trip: TripRows) =>
  sql<number>`(select count(*)::int from ${tripAssignments} where ${tripAssignments.tripId} = ${trip.id})`.mapWith(
    Number,
  );

/**
 * `sellableSeats` spelled in SQL, for the one place the number has to be
 * compared inside the query: `hasSpace`'s `having`, which a page of results
 * cannot filter after the fact. Every row read returns the number through
 * `sellableSeats` itself; `certificate-ceiling.test.ts` pins the two together.
 */
export function tripSellableSeatsSql(trip: TripRows) {
  return sql<number>`greatest(0, least(
    ${trip.capacity},
    coalesce(${tripBoatCertifiedPassengers(trip)}, ${trip.capacity}),
    coalesce(${tripBoatCapacity(trip)} - ${tripAssignedCrewCount(trip)}, ${trip.capacity})
  ))`.mapWith(Number);
}

/** A counted trip row with its seats on sale beside its stated capacity. */
export function withSellableCapacity<T extends { capacity: number }>(
  trip: T,
  certifiedPassengers: number | null,
  boatCapacity: number | null,
  assignedCrewCount: number,
): T & { boatCapacity: number | null; assignedCrewCount: number; sellableCapacity: number } {
  return {
    ...trip,
    boatCapacity,
    assignedCrewCount,
    sellableCapacity: sellableSeats(
      trip.capacity,
      certifiedPassengers,
      boatCapacity,
      assignedCrewCount,
    ),
  };
}

/**
 * **A booking that still holds a seat**, as a SQL predicate.
 *
 * Why, at length: `docs/engineering/code-notes/db-trips-trips-queries.md`, "seatHeld".
 */
export const seatHeld = eq(bookings.status, "booked");

/**
 * **A booking that is not cancelled**, as a SQL predicate: the
 * other of the two meanings a reader of `bookings.status` has, and the one that
 * is *not* {@link seatHeld}. It keeps a `no_show`, which has released its seat
 * but is still on the roster, the manifest, the gear register and the buddy
 * builder: a diver marked absent stays where the crew can see them. Use
 * `seatHeld` for a count of seats, this for "everyone who was ever on the
 * boat's list". `scripts/check-live-reads.mjs` refuses the spelled-out
 * `ne(bookings.status, "cancelled")` so a reader names which one it means.
 */
export const seatNotCancelled = ne(bookings.status, "cancelled");

/**
 * A released seat (`no_show`) whose diver the desk has since seen at the dock,
 * with that observation still waiting for this departure's seat:
 * pending, or in conflict only because the boat or the session has no room
 * (`SEAT_WAITING_CONFLICTS`, src/lib/boarding/boarding-observations.ts). Occupancy
 * only: such a seat is not on the expected list until the observation is
 * applied.
 */
const seatAwaitedAtDock = and(
  eq(bookings.status, "no_show"),
  sql`exists (select 1 from ${boardingObservations} where ${boardingObservations.bookingId} = ${bookings.id} and ${boardingObservations.tripId} = ${bookings.tripId} and ${boardingObservations.shopId} = ${bookings.shopId} and (${boardingObservations.state} = 'pending' or (${boardingObservations.state} = 'conflict' and ${inArray(boardingObservations.conflictCode, [...SEAT_WAITING_CONFLICTS])})))`,
);

/**
 * The join that makes `booked` a count of the seats somebody is holding rather
 * than of every row. Exported so every reader counts seats with the same
 * predicate the schedule does, rather than a second spelling of it.
 */
export const liveBookingJoin = (trip: TripRows) => and(eq(bookings.tripId, trip.id), seatHeld);

/**
 * The divers among the seats a `liveBookingJoin` counts. `count(bookings.id)`
 * rather than `count(*)`, so a departure with no seats counts zero through the
 * left join. A function so each select gets its own expression.
 */
export const bookedDiversCount = () =>
  sql<number>`count(${bookings.id}) filter (where ${bookings.participantType} = 'diver')`.mapWith(
    Number,
  );

/** The snorkelers among the held seats, the same count shape as `bookedDiversCount`. */
export const bookedSnorkelersCount = () =>
  sql<number>`count(${bookings.id}) filter (where ${bookings.participantType} = 'snorkeler')`.mapWith(
    Number,
  );

/**
 * **Every seat held on a departure, and the divers among them** — the two
 * numbers the two limits are measured against (ADR 20261007-participant-types).
 *
 * Why, at length: `docs/engineering/code-notes/db-trips-trips-queries.md`, "heldSeatCounts".
 */
export async function heldSeatCounts(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  options: {
    /**
     * False: only the seats actually held, without the dock sightings still
     * waiting. The allocation measures a sighting against these alone, so
     * waiting sightings never hold places from one another.
     */
    awaited?: boolean;
    /** A seat measured for itself, which must not count against its own place. */
    exceptBookingId?: string;
  } = {},
): Promise<SeatCounts> {
  const [row] = await tx
    .select({
      aboard: count(bookings.id),
      divers: sql<number>`count(*) filter (where ${bookings.participantType} = 'diver')`.mapWith(
        Number,
      ),
    })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        options.awaited === false ? seatHeld : or(seatHeld, seatAwaitedAtDock),
        options.exceptBookingId ? ne(bookings.id, options.exceptBookingId) : undefined,
      ),
    );
  return { aboard: row?.aboard ?? 0, divers: row?.divers ?? 0 };
}

/**
 * **The passenger capacity a seat-granting gate measures against** (H-20261009-certificate-caps-seats):
 * the departure's passenger places, capped at the boat's passenger certificate
 * and total-occupant capacity after assigning one place per crew member
 * (`sellableSeats`). A grant calls this inside the transaction holding the
 * trip-row lock, beside `heldSeatCounts`, and hands it to `seatRefusal` in
 * place of `trip.capacity`. Crew writers take that same trip lock, and the
 * boat read is shared-locked after it, so either writer sees the other commit.
 * A deleted boat still binds: the hull is the same hull.
 */
export async function sellableCapacity(
  tx: DbExecutor,
  trip: {
    shopId: string;
    boatId: string | null;
    capacity: number;
    id?: string;
    tripId?: string;
  },
): Promise<number> {
  const tripId = trip.id ?? trip.tripId;
  if (!tripId) throw new Error("sellableCapacity requires the trip id to count assigned crew");
  const [boat] = trip.boatId
    ? await tx
        .select({ capacity: boats.capacity, certifiedPassengers: boats.certifiedPassengers })
        .from(boats)
        .where(and(eq(boats.id, trip.boatId), eq(boats.shopId, trip.shopId)))
        // Seat grants already hold the trip row. Boat-capacity edits lock
        // affected trips before the boat row, so this shared read keeps the
        // same trip -> boat lock order.
        .for("share", { of: boats })
        .limit(1)
    : [];
  const [crew] = await tx
    .select({ total: count() })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, tripId));
  return sellableSeats(
    trip.capacity,
    boat?.certifiedPassengers ?? null,
    boat?.capacity ?? null,
    crew?.total ?? 0,
  );
}

/**
 * **The first day a hull is in the yard that these legs hold it**, or null when the yard misses
 * them all.
 * The one question every door that puts a departure on a boat asks before it
 * writes: a move, a copy, a reinstatement. Each leg holds the hull from the
 * shop-local day it starts through the day it ends (`hullHeldSpans`). Null
 * for no boat or a boat with no window; a day for another shop's boat
 * (`HULL_NOT_IN_SHOP`). Every caller is about to write, so the window is read
 * under the same share lock the roll takes: a window saved mid-move waits for
 * the move's commit (attacker review).
 */
export async function firstYardDayOn(
  tx: DbExecutor,
  shopId: string,
  boatId: string | null,
  legs: readonly { startsAt: Date; endsAt: Date }[],
  timeZone: string,
): Promise<CalendarDate | null> {
  if (!boatId) return null;
  const window = await boatServiceWindowOf(tx, shopId, boatId, { lock: true });
  return firstHeldDayInWindow(window, hullHeldSpans(legs, timeZone));
}

/**
 * A boat's yard window, read once for a caller that asks about many days;
 * null for no boat or no window. A boat id this shop does not own reads as
 * {@link HULL_NOT_IN_SHOP}, always in the yard, so no guard passes it.
 */
export async function boatServiceWindowOf(
  tx: DbExecutor,
  shopId: string,
  boatId: string | null,
  options: { lock?: boolean } = {},
): Promise<ServiceWindow | null> {
  if (!boatId) return null;
  const read = tx
    .select({
      outOfServiceFrom: boats.outOfServiceFrom,
      outOfServiceUntil: boats.outOfServiceUntil,
      outOfServiceReason: boats.outOfServiceReason,
    })
    .from(boats)
    .where(and(eq(boats.id, boatId), eq(boats.shopId, shopId)))
    .limit(1);
  // **The nightly roll reads the window under a share lock**: it
  // decides what to put on a hull from this row and then writes, so a window
  // saved between the read and the insert would leave a departure in a yard
  // week. A share lock makes the save wait for the roll's commit, and the next
  // roll reads the new window. A read that only answers a question stays unlocked.
  const [boat] = options.lock ? await read.for("share") : await read;
  if (!boat) return HULL_NOT_IN_SHOP;
  return boatServiceWindow(boat);
}

/** The boat's certificate passenger limit, or null when there is no boat or none recorded. */
export async function boatCertifiedPassengers(
  tx: DbExecutor,
  shopId: string,
  boatId: string | null,
): Promise<number | null> {
  if (!boatId) return null;
  const [boat] = await tx
    .select({ certifiedPassengers: boats.certifiedPassengers })
    .from(boats)
    .where(and(eq(boats.id, boatId), eq(boats.shopId, shopId)))
    .limit(1);
  return boat?.certifiedPassengers ?? null;
}

/**
 * Where each of these departures actually goes, in one query.
 *
 * The list readers above join `dive_sites` on `tripPrimarySiteId`, the first
 * dive's chosen site: enough for the forecast point and the calendar feed's
 * location, never enough to *tell a diver where the boat goes*. A two-site day
 * named one site. This reads the dives themselves, so a card can say both how
 * many sites the trip visits and how many tanks are still open.
 *
 * Shop ownership is proven on the query, through the trip and again on each
 * site (the CR-007 house rule). A departure with no dive rows is absent from
 * the map; every write path mints one row per planned dive.
 */
export async function tripDiveSiteSummaries(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, TripDiveSiteSummary>> {
  if (tripIds.length === 0) return new Map();
  const rows = await db
    .select({
      tripId: trips.id,
      diveNumber: tripDives.diveNumber,
      siteId: diveSites.id,
      siteName: diveSites.name,
    })
    .from(trips)
    .leftJoin(tripDives, eq(tripDives.tripId, trips.id))
    .leftJoin(diveSites, and(eq(diveSites.id, tripDives.diveSiteId), eq(diveSites.shopId, shopId)))
    .where(and(inArray(trips.id, tripIds), eq(trips.shopId, shopId)))
    .orderBy(asc(trips.id), asc(tripDives.diveNumber));

  const byTrip = new Map<string, TripDiveSiteRef[]>();
  for (const row of rows) {
    const dives = byTrip.get(row.tripId) ?? [];
    // `diveNumber` is null only when the left join found no dive row at all.
    if (row.diveNumber !== null) {
      dives.push({
        diveNumber: row.diveNumber,
        site: row.siteId && row.siteName ? { id: row.siteId, name: row.siteName } : null,
      });
    }
    byTrip.set(row.tripId, dives);
  }

  const summaries = new Map<string, TripDiveSiteSummary>();
  for (const [tripId, dives] of byTrip) {
    // A trip with no dive rows says nothing — never "0 sites, 0 open tanks",
    // which a surface would read as a real, empty answer.
    if (dives.length > 0) summaries.set(tripId, summarizeTripDiveSites(dives));
  }
  return summaries;
}

/**
 * Board-wide aggregates for the staff stat tiles, computed in the database so
 * they stay exact when the list itself is paged.
 */
export async function upcomingScheduleStats(
  db: AppDb,
  shopId: string,
  now: Date = nowDate(),
): Promise<{ departures: number; booked: number; openSeats: number; atCapacity: number }> {
  const perTrip = db
    .select({
      tripId: tripsWithDeleted.id,
      capacity: tripSellableSeatsSql(tripsWithDeleted).as("capacity"),
      booked: count(bookings.id).as("booked"),
    })
    .from(tripsWithDeleted)
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        gte(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .as("per_trip");

  const [row] = await db
    .select({
      departures: count(),
      booked: sql<number>`coalesce(sum(${perTrip.booked}), 0)::int`,
      capacity: sql<number>`coalesce(sum(${perTrip.capacity}), 0)::int`,
      atCapacity: sql<number>`count(*) filter (where ${perTrip.booked} >= ${perTrip.capacity})::int`,
    })
    .from(perTrip);

  const departures = row?.departures ?? 0;
  const booked = row?.booked ?? 0;
  return {
    departures,
    booked,
    openSeats: Math.max(0, (row?.capacity ?? 0) - booked),
    atCapacity: row?.atCapacity ?? 0,
  };
}

/**
 * First and last upcoming departure, to pick the calendar's default month and
 * bound its pager without loading a single trip row.
 */
export async function upcomingScheduleRange(
  db: DbExecutor,
  shopId: string,
  now: Date = nowDate(),
  options: { publicOnly?: boolean } = {},
): Promise<{ first: Date | null; last: Date | null }> {
  const [range] = await db
    .select({
      first: sql<string | null>`min(${trips.startsAt})`,
      last: sql<string | null>`max(${trips.startsAt})`,
    })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        options.publicOnly ? eq(trips.isPrivate, false) : undefined,
        gte(trips.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
      ),
    );
  return {
    first: range?.first ? new Date(range.first) : null,
    last: range?.last ? new Date(range.last) : null,
  };
}
