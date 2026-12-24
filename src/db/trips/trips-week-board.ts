import { and, asc, countDistinct, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  courses,
  diveSites,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import { shiftWeek, weekDates } from "@/lib/crew-and-boats/week-board";
import { recordFrom } from "@/lib/platform/typed-record";
import { sellableSeats } from "@/lib/safety/boat-safety";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { wallTimeToUtc } from "@/lib/time/zoned";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import {
  type HullHeldSpan,
  hullHeldSpans,
  type ServiceWindow,
  serviceWindowFrom,
} from "@/lib/trips/service-window";
import { tripPrimarySiteId } from "./trip-primary-site";
import {
  liveBookingJoin,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "./trips-queries";

/** One single-day departure as the week board draws it. */
export type WeekBoardEntry = {
  tripId: string;
  title: string;
  /** A rehearsal departure (ADR 20261012-rehearsal-departures): its own mark, and no price prompt. */
  isRehearsal: boolean;
  startsAt: Date;
  endsAt: Date;
  booked: number;
  capacity: number;
  /** Per seat, as the booking charges it: a course session's is the course total (H-20261014-course-session-price). */
  priceCents: number | null;
  /**
   * `sailed` once the boat is back — the departure has *ended*, with the
   * standing one-hour late-arrival buffer every "has it sailed" check in this
   * app carries (AGENTS.md). A past column's entries are read, not worked, so
   * this is the one fact that separates the two.
   */
  status: "upcoming" | "sailed";
  courseId: string | null;
  /**
   * The site this departure is diving, and the hull it is on. **What a cell
   * says that its neighbours do not.** Every title in a column shares its
   * prefix ("Dawn Two-Tank — …", "Morning Two-Tank — …") and a 150px column
   * clips exactly the half that differs, so the site leads the cell's meta
   * line instead of being the thing the ellipsis eats. `boatId` is not read
   * by any cell: it is what lets the caller ask the day the stream's own
   * question — more departures than boats, or one hull in two places at once
   * (`src/features/crew-and-boats/boats/rules.ts`) — which is the board's whole question and had no
   * answer at desktop.
   */
  diveSiteName: string | null;
  boatId: string | null;
  /** A shore or pool session has no hull to be in two places at once. */
  diveMode: "boat" | "shore" | "pool";
  /**
   * The site's closure window, or null when it is open: the
   * board warns about a departure planned there inside it.
   */
  diveSiteClosure: ServiceWindow | null;
};

/**
 * A multi-day course session as the week board draws it: one bar across the
 * days it owns, never one entry per day. `firstDay`/`lastDay` are the shop's
 * own calendar dates and may sit outside the week being drawn — a course that
 * starts on Sunday and runs into Tuesday is the same object read from either
 * week, and the caller clamps it to the columns it has.
 */
export type WeekBoardSpan = {
  tripId: string;
  title: string;
  firstDay: CalendarDate;
  lastDay: CalendarDate;
  /**
   * The instant the run begins, and how many days it meets on. A span opens
   * the same move/copy/remove panels a day entry does — a course drawn as one
   * bar still has to be movable — and those forms are a date, a time and "all
   * {count} days move together".
   */
  startsAt: Date;
  dayCount: number;
  /**
   * `sailed` once the whole run is behind, with the same one-hour
   * late-arrival buffer a day entry carries: a course still meeting on Friday
   * is not a thing to be told nothing about on Wednesday.
   */
  status: "upcoming" | "sailed";
  booked: number;
  capacity: number;
  /** Per seat, as the booking charges it: a course session's is the course total (H-20261014-course-session-price). */
  priceCents: number | null;
  instructorName: string | null;
};

/**
 * **A hull a departure on this week's board holds, and the days it holds it**
 * (glossary "Holds the hull"). Every boat departure that touches
 * the week, one-day entries and spans alike, and one that left the night
 * before the week and ties up inside it: what the yard warning reads, column
 * by column.
 */
export type WeekBoardHold = { boatId: string; spans: HullHeldSpan[] };

/** Every departure with a meeting window inside the week, with what the board says about it. */
function departuresTouching(db: DbExecutor, shopId: string, from: Date, to: Date) {
  // Overlap, not containment: a course that met on Sunday and meets again on
  // Monday belongs to both weeks. The join is on the meeting windows rather
  // than on `trips.startsAt` for exactly that reason.
  return db
    .select({
      trip: tripsWithDeleted,
      diveSiteName: diveSites.name,
      diveSiteClosedFrom: diveSites.closedFrom,
      diveSiteClosedUntil: diveSites.closedUntil,
      diveSiteClosureReason: diveSites.closureReason,
      certifiedPassengers: tripBoatCertifiedPassengers(tripsWithDeleted),
      boatCapacity: tripBoatCapacity(tripsWithDeleted),
      assignedCrewCount: tripAssignedCrewCount(tripsWithDeleted),
      // `countDistinct`, not `count`: the meeting-window join multiplies a
      // multi-day course's rows by its days, and a plain count would report a
      // three-day class as three times as booked as it is.
      booked: countDistinct(bookings.id),
      // A course session is priced at the course total the booking charges,
      // as the public schedule rows read it (H-20261014-course-session-price), never the trip row's own.
      course: {
        title: courses.title,
        priceCents: courses.priceCents,
        eLearningPriceCents: courses.eLearningPriceCents,
      },
    })
    .from(tripsWithDeleted)
    .innerJoin(tripScheduleDays, eq(tripScheduleDays.tripId, tripsWithDeleted.id))
    .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)))
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
    .where(
      and(
        isNull(tripsWithDeleted.deletedAt),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        lt(tripScheduleDays.startsAt, to),
        gt(tripScheduleDays.endsAt, from),
      ),
    )
    .groupBy(tripsWithDeleted.id, diveSites.id, courses.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
}

/** Every meeting window of these departures, by departure. */
async function meetingLegsByTrip(
  db: DbExecutor,
  tripIds: string[],
): Promise<Map<string, { startsAt: Date; endsAt: Date }[]>> {
  // Every meeting window of every trip that touched the week, not just the
  // windows inside it: a span has to state the run it really is, and a trip
  // is multi-day or not regardless of how much of it this week can see.
  const dayRows = await db
    .select({
      tripId: tripScheduleDays.tripId,
      dayNumber: tripScheduleDays.dayNumber,
      startsAt: tripScheduleDays.startsAt,
      endsAt: tripScheduleDays.endsAt,
    })
    .from(tripScheduleDays)
    .where(inArray(tripScheduleDays.tripId, tripIds))
    .orderBy(asc(tripScheduleDays.tripId), asc(tripScheduleDays.dayNumber));
  const legsByTrip = new Map<string, { startsAt: Date; endsAt: Date }[]>();
  for (const row of dayRows) {
    const list = legsByTrip.get(row.tripId) ?? [];
    list.push(row);
    legsByTrip.set(row.tripId, list);
  }
  return legsByTrip;
}

/** Fill in who teaches each span. */
async function nameSpanInstructors(db: DbExecutor, spans: WeekBoardSpan[]): Promise<void> {
  if (spans.length === 0) return;
  // Who is teaching it — the one fact a course bar carries that a departure
  // entry does not, and the reason a shop looks at the bar at all. One
  // batched read for the spans only; the day entries never ask.
  const teachers = await db
    .select({
      tripId: tripAssignments.tripId,
      name: peopleWithRemoved.fullName,
      role: personRoles.role,
    })
    .from(tripAssignments)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .leftJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(
      inArray(
        tripAssignments.tripId,
        spans.map((span) => span.tripId),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName));
  for (const span of spans) {
    const crew = teachers.filter((row) => row.tripId === span.tripId);
    span.instructorName =
      crew.find((row) => row.role === "instructor")?.name ?? crew[0]?.name ?? null;
  }
}

/**
 * One week of the staff board, as seven day buckets and the spans that cross
 * them — the desktop reading of the same rows the cursor stream pages
 * (ADR 20260827-clearwater-surface-language, decision 5).
 *
 * **A multi-day departure appears exactly once, as a span.** It is never also
 * dropped into the day cells it covers: a three-day course rendered four times
 * (a bar and three entries) is the same fact said four times, which principle
 * 9 spends this whole redesign removing.
 *
 * Bounded by construction — one week, one shop — so unlike the stream this
 * needs no cursor. It is a *different reading*, not a second stream: nothing
 * here touches `pagedUpcomingTripsWithCounts`'s keyset contract, and the two
 * page by different parameters that deliberately never mix.
 *
 * Reads through the `trips` view, so a departure taken off the board is gone from
 * the week as well as from the stream.
 */
export async function weekBoard(
  db: DbExecutor,
  shopId: string,
  weekStartIso: CalendarDate,
  timeZone: string,
  now: Date = nowDate(),
): Promise<{
  days: Record<CalendarDate, WeekBoardEntry[]>;
  spans: WeekBoardSpan[];
  held: WeekBoardHold[];
}> {
  const dayIsos = weekDates(weekStartIso);
  const from = wallTimeToUtc({ ...midnightOf(weekStartIso), hour: 0, minute: 0 }, timeZone);
  const to = wallTimeToUtc(
    { ...midnightOf(shiftWeek(weekStartIso, 1)), hour: 0, minute: 0 },
    timeZone,
  );
  // Every column exists whether or not anything sails in it: an empty cell is
  // the information the grid is for, and a caller that had to invent the gaps
  // would be re-deriving the calendar this query already knows.
  const days: Record<CalendarDate, WeekBoardEntry[]> = recordFrom(dayIsos, () => []);

  const overlapping = await departuresTouching(db, shopId, from, to);

  if (overlapping.length === 0) return { days, spans: [], held: [] };

  const legsByTrip = await meetingLegsByTrip(
    db,
    overlapping.map((row) => row.trip.id),
  );
  const windowsByTrip = new Map(
    [...legsByTrip].map(([tripId, legs]) => [tripId, legs.map((leg) => leg.startsAt)]),
  );
  const held: WeekBoardHold[] = overlapping.flatMap(({ trip }) =>
    trip.diveMode === "boat" && trip.boatId
      ? [
          {
            boatId: trip.boatId,
            spans: hullHeldSpans(legsByTrip.get(trip.id) ?? [trip], timeZone),
          },
        ]
      : [],
  );

  const spans: WeekBoardSpan[] = [];
  const sailedBefore = new Date(now.getTime() - DEPARTURE_BUFFER_MS);
  for (const {
    trip,
    diveSiteName,
    diveSiteClosedFrom,
    diveSiteClosedUntil,
    diveSiteClosureReason,
    booked,
    course,
    certifiedPassengers,
    boatCapacity,
    assignedCrewCount,
  } of overlapping) {
    const priceCents = perDiverBookingPriceCents(trip, course);
    // Sailed rows have no live availability to report, and their crew
    // assignments are not historical snapshots. For current and upcoming
    // departures, show the same passenger ceiling the booking gate enforces.
    const capacity =
      trip.endsAt < sailedBefore
        ? trip.capacity
        : sellableSeats(trip.capacity, certifiedPassengers, boatCapacity, assignedCrewCount);
    // A trip with no meeting rows at all is its own single window — the same
    // reading `tripScheduleDayCounts` callers already take.
    const windows = windowsByTrip.get(trip.id) ?? [trip.startsAt];
    if (windows.length > 1) {
      spans.push({
        tripId: trip.id,
        title: trip.title,
        firstDay: calendarDateInTimezone(windows[0] ?? trip.startsAt, timeZone),
        lastDay: calendarDateInTimezone(windows.at(-1) ?? trip.endsAt, timeZone),
        startsAt: windows[0] ?? trip.startsAt,
        dayCount: windows.length,
        status: trip.endsAt < sailedBefore ? "sailed" : "upcoming",
        booked,
        capacity,
        priceCents,
        instructorName: null,
      });
      continue;
    }
    const dayIso = calendarDateInTimezone(trip.startsAt, timeZone);
    days[dayIso]?.push({
      tripId: trip.id,
      title: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      booked,
      capacity,
      priceCents,
      isRehearsal: trip.isRehearsal,
      status: trip.endsAt < sailedBefore ? "sailed" : "upcoming",
      courseId: trip.courseId,
      diveSiteName,
      boatId: trip.boatId,
      diveMode: trip.diveMode,
      diveSiteClosure: serviceWindowFrom(
        diveSiteClosedFrom,
        diveSiteClosedUntil,
        diveSiteClosureReason,
      ),
    });
  }
  for (const iso of dayIsos) {
    days[iso]?.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  }

  await nameSpanInstructors(db, spans);

  return { days, spans, held };
}

/** A calendar date as the wall-clock parts `wallTimeToUtc` reads — midnight, shop-local. */
function midnightOf(date: CalendarDate): { year: number; month: number; day: number } {
  const [year, month, day] = date.split("-").map(Number);
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 };
}
