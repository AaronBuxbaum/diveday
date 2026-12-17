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

/** Reading the board: schedule lists, aggregates and calendar feeds; prefer the keyset-paged reads. */

/** Every departure the shop ever listed, cancelled included, so the shop home knows a first trip. */
export async function countShopTrips(db: DbExecutor, shopId: string): Promise<number> {
  const [row] = await db.select({ total: count() }).from(trips).where(eq(trips.shopId, shopId));
  return row?.total ?? 0;
}

/**
 * The course and dive-site columns a board row carries: every column except the wide ones (template snapshot,
 * course long-form content, site undo payload) that no board renders and that the pre-`LIMIT` sort would drag.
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
  /** Seats this departure may sell (H-20261009-certificate-caps-seats): `capacity` capped by the boat (`sellableSeats`). */
  sellableCapacity: number;
  /** Divers among `booked` (ADR 20261007-participant-types): what the ratio supervises. */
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
 * Trips for offline-manifest auto-save (ADR 20260726-shopwide-offline-manifest-priming): scheduled, not ended,
 * starting by `until`. Includes a trip underway; bounded in SQL because every staff tab polls it.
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

/** Departures in the shop's own day (`shopDayBounds`), in clock order; cancelled and deleted departures excluded. */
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

/** The boat's certificate passenger limit as a scalar subquery, shop-scoped; a deleted boat's certificate still binds. */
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

/** `sellableSeats` in SQL, for `hasSpace`'s `having`; `certificate-ceiling.test.ts` pins the two together. */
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

/** A booking that holds a seat (`docs/engineering/code-notes/db-trips-trips-queries.md`). */
export const seatHeld = eq(bookings.status, "booked");

/**
 * A booking not cancelled: keeps a `no_show` on the roster and manifest. `seatHeld` counts seats; this is everyone
 * on the list. `scripts/check-live-reads.mjs` refuses the spelled-out form.
 */
export const seatNotCancelled = ne(bookings.status, "cancelled");

/** A `no_show` seen at the dock, its observation still waiting for this seat (`SEAT_WAITING_CONFLICTS`); occupancy only. */
const seatAwaitedAtDock = and(
  eq(bookings.status, "no_show"),
  sql`exists (select 1 from ${boardingObservations} where ${boardingObservations.bookingId} = ${bookings.id} and ${boardingObservations.tripId} = ${bookings.tripId} and ${boardingObservations.shopId} = ${bookings.shopId} and (${boardingObservations.state} = 'pending' or (${boardingObservations.state} = 'conflict' and ${inArray(boardingObservations.conflictCode, [...SEAT_WAITING_CONFLICTS])})))`,
);

/** The join that counts held seats, shared so every reader uses the schedule's predicate. */
export const liveBookingJoin = (trip: TripRows) => and(eq(bookings.tripId, trip.id), seatHeld);

/** Divers among held seats; `count(bookings.id)` so the left join counts zero. */
export const bookedDiversCount = () =>
  sql<number>`count(${bookings.id}) filter (where ${bookings.participantType} = 'diver')`.mapWith(
    Number,
  );

/** The snorkelers among the held seats, the same count shape as `bookedDiversCount`. */
export const bookedSnorkelersCount = () =>
  sql<number>`count(${bookings.id}) filter (where ${bookings.participantType} = 'snorkeler')`.mapWith(
    Number,
  );

/** Held seats and the divers among them (ADR 20261007-participant-types; `docs/engineering/code-notes/db-trips-trips-queries.md`). */
export async function heldSeatCounts(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  options: {
    /** False: held seats only, so waiting sightings never hold places from one another. */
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
 * The capacity a seat-granting gate measures against (H-20261009-certificate-caps-seats). Called inside the trip-row
 * lock beside `heldSeatCounts`; crew writers take that lock and the boat read is share-locked, so each sees the
 * other's commit. A deleted boat still binds.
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
 * The first yard day these legs would hold the hull, or null. Every door putting a departure on a boat asks before
 * writing; reads under the roll's share lock so a window saved mid-move waits.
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

/** A boat's yard window, or null; a boat not this shop's reads as {@link HULL_NOT_IN_SHOP}, always in the yard. */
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
  // The nightly roll reads under a share lock so a window save waits for its commit; read-only callers stay unlocked.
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
 * Every dive site of these departures in one query (the list's `tripPrimarySiteId` names only the first). Shop
 * ownership is proven on trip and site (CR-007); a departure with no dive rows is absent.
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

/** Board-wide stat-tile aggregates, computed in SQL so paging cannot skew them. */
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

/** First and last upcoming departure, for the calendar's default month and pager bounds. */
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
