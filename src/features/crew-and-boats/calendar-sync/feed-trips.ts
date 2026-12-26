import { and, asc, eq, exists, gte, isNull, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  courses,
  diveSites,
  includingRehearsals,
  includingRemoved,
  peopleWithRemoved,
  tripAssignments,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import { notRehearsal, tripPrimarySiteId } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import type { FeedTrip } from "./feed-document";
import type { FeedScope } from "./feed-store";

/**
 * How far back and forward a feed publishes. A subscribing calendar re-reads
 * the whole document every poll, so an unbounded feed would grow without limit
 * and re-send years of history on every fetch. The past window exists so a
 * just-finished trip doesn't vanish from the calendar mid-morning.
 */
export const FEED_PAST_DAYS = 14;
export const FEED_FUTURE_DAYS = 180;

/**
 * The departures a feed covers, one entry per scheduled day.
 *
 * Cancelled trips are excluded rather than published as cancelled events:
 * METHOD:PUBLISH has no reliable cancellation verb across Google, Apple, and
 * Outlook, so dropping the UID is what actually removes it from the
 * subscriber's calendar.
 *
 * **No diver ever appears in a feed.** The selection below reaches trips,
 * courses, dive sites, and `trip_assignments` — the crew — and deliberately
 * never touches `bookings`. A feed URL is a bearer credential that will be
 * pasted into Google's servers and synced to a phone, so the roster (with its
 * names, and one join away its medical and waiver state) has no business in
 * it. `feed-trips.test.ts` asserts this; do not add a roster here.
 */
export async function listFeedTrips(
  db: DbExecutor,
  input: { shopId: string; personId: string; scope: FeedScope; now?: Date },
): Promise<FeedTrip[]> {
  const now = input.now ?? nowDate();
  const from = new Date(now.getTime() - FEED_PAST_DAYS * 24 * 60 * 60 * 1000);
  const until = new Date(now.getTime() + FEED_FUTURE_DAYS * 24 * 60 * 60 * 1000);

  const conditions = [
    eq(tripsWithDeleted.shopId, input.shopId),
    eq(tripsWithDeleted.status, "scheduled"),
    gte(tripsWithDeleted.endsAt, from),
    lt(tripsWithDeleted.startsAt, until),
  ];
  // A crew member's own feed reads only their trips; the joins below still fold in the whole crew.
  if (input.scope !== "shop_trips")
    conditions.push(
      exists(
        sql`(select 1 from ${includingRehearsals(tripAssignments, "asked only of a departure the feed kept")} as mine where mine.trip_id = ${tripsWithDeleted.id} and mine.person_id = ${input.personId})`,
      ),
    );

  const rows = await db
    .select({
      tripId: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      tripStartsAt: tripsWithDeleted.startsAt,
      tripEndsAt: tripsWithDeleted.endsAt,
      revision: tripsWithDeleted.revision,
      courseTitle: courses.title,
      siteName: diveSites.name,
      meetingPointLabel: tripsWithDeleted.meetingPointLabel,
      meetingPointAddress: tripsWithDeleted.meetingPointAddress,
      dayNumber: tripScheduleDays.dayNumber,
      dayStartsAt: tripScheduleDays.startsAt,
      dayEndsAt: tripScheduleDays.endsAt,
      crewName: peopleWithRemoved.fullName,
      crewPersonId: tripAssignments.personId,
    })
    .from(tripsWithDeleted)
    .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
    .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)))
    // Left, not inner: a trip with no `trip_schedule_days` rows is a
    // single-day trip whose span lives on the trip row itself. An inner join
    // silently drops those, which for a calendar means a captain's departure
    // is simply missing — the exact failure this feature exists to prevent.
    .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, tripsWithDeleted.id))
    .leftJoin(tripAssignments, eq(tripAssignments.tripId, tripsWithDeleted.id))
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .where(and(...conditions, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)))
    .orderBy(
      asc(tripsWithDeleted.startsAt),
      asc(tripScheduleDays.dayNumber),
      asc(peopleWithRemoved.fullName),
    );

  // A row is (trip × day × crew member), so fold back to one entry per
  // trip-day carrying the whole crew list.
  const byKey = new Map<string, FeedTrip>();
  const crewByKey = new Map<string, Set<string>>();
  const assignedTrips = new Set<string>();

  for (const row of rows) {
    if (row.crewPersonId === input.personId) assignedTrips.add(row.tripId);
    const key = `${row.tripId}:${row.dayNumber ?? "single"}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        tripId: row.tripId,
        dayNumber: row.dayNumber,
        title: row.title,
        courseTitle: row.courseTitle,
        startsAt: row.dayStartsAt ?? row.tripStartsAt,
        endsAt: row.dayEndsAt ?? row.tripEndsAt,
        // Where the crew shows up wins over where the dive happens — a site
        // out on the water is not a place a calendar app can point anyone
        // toward, and a departure with its own meeting point is exactly the
        // case where the dive site's name would send
        // a captain to the wrong parking lot. Falls back to the dive site,
        // unchanged, for the far more common case where the meeting point is
        // unset and the answer really is "the shop".
        location: row.meetingPointLabel
          ? [row.meetingPointLabel, row.meetingPointAddress].filter(Boolean).join(", ")
          : row.siteName,
        crew: [],
        revision: row.revision,
      });
    }
    if (row.crewName) {
      const crew = crewByKey.get(key) ?? new Set<string>();
      crew.add(row.crewName);
      crewByKey.set(key, crew);
    }
  }

  const all = [...byKey.entries()].map(([key, trip]) => ({
    ...trip,
    crew: [...(crewByKey.get(key) ?? [])].sort((a, b) => a.localeCompare(b)),
  }));

  const scoped =
    input.scope === "shop_trips" ? all : all.filter((trip) => assignedTrips.has(trip.tripId));

  return scoped.sort(
    (a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime() || (a.dayNumber ?? 0) - (b.dayNumber ?? 0),
  );
}
