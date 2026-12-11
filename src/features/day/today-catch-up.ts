import { and, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  activityEventsAllAudiences,
  bookings,
  includingRemoved,
  peopleWithRemoved,
  todayReadMarkEvents,
  todayReadMarks,
  tripHelpRequests,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { asCatchUpEvents, deskLine, rosterStillSaysIt } from "@/db/trips/trip-read-marks";
import type { CatchUpEvent } from "@/lib/day/catch-up";
import { shopDayBounds } from "@/lib/time/zoned";

type Reader = { shopId: string; personId: string; now: Date; timeZone: string };
type TodayEvent = CatchUpEvent & {
  id: string;
  tripId: string;
  tripTitle: string;
  tripStartsAt: Date;
};

/** Exact event IDs matter: sequence numbers can commit out of order. */
export async function readTodayCatchUp(
  db: AppDb,
  input: Reader,
): Promise<{
  mark: { at: Date } | null;
  events: TodayEvent[];
  snapshotIds: string[];
}> {
  const day = shopDayBounds(input.now, input.timeZone);
  const [mark] = await db
    .select({ id: todayReadMarks.id, at: todayReadMarks.lastSeenAt })
    .from(todayReadMarks)
    .where(
      and(
        eq(todayReadMarks.shopId, input.shopId),
        eq(todayReadMarks.personId, input.personId),
        eq(todayReadMarks.dayStart, day.from),
      ),
    )
    .limit(1);
  const rows = await db
    .select({
      id: activityEventsAllAudiences.id,
      code: activityEventsAllAudiences.code,
      params: activityEventsAllAudiences.params,
      seq: activityEventsAllAudiences.seq,
      occurredAt: activityEventsAllAudiences.occurredAt,
      subjectName: peopleWithRemoved.fullName,
      tripId: trips.id,
      tripTitle: trips.title,
      tripStartsAt: trips.startsAt,
    })
    .from(activityEventsAllAudiences)

    .innerJoin(trips, eq(trips.id, activityEventsAllAudiences.tripId))
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, activityEventsAllAudiences.subjectPersonId),
        eq(peopleWithRemoved.shopId, input.shopId),
      ),
    )
    .leftJoin(
      bookings,
      and(eq(bookings.id, activityEventsAllAudiences.bookingId), eq(bookings.shopId, input.shopId)),
    )
    .leftJoin(
      tripHelpRequests,
      and(
        eq(tripHelpRequests.bookingId, activityEventsAllAudiences.bookingId),
        eq(tripHelpRequests.shopId, input.shopId),
      ),
    )
    .leftJoin(
      todayReadMarkEvents,
      and(
        eq(todayReadMarkEvents.eventId, activityEventsAllAudiences.id),
        eq(todayReadMarkEvents.shopId, input.shopId),
        mark ? eq(todayReadMarkEvents.markId, mark.id) : sql`false`,
      ),
    )
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, input.shopId),
        eq(activityEventsAllAudiences.audience, "staff"),
        deskLine(),
        eq(trips.shopId, input.shopId),
        gte(trips.startsAt, day.from),
        lt(trips.startsAt, day.to),
        gte(activityEventsAllAudiences.occurredAt, day.from),
        rosterStillSaysIt(),
        or(
          isNull(activityEventsAllAudiences.actorPersonId),
          ne(activityEventsAllAudiences.actorPersonId, input.personId),
        ),
        mark ? isNull(todayReadMarkEvents.eventId) : undefined,
      ),
    )
    .orderBy(activityEventsAllAudiences.seq);
  // A row whose names feed no sentence (a seat moved away after it was turned
  // away) is no line at all, so it is neither shown nor acknowledged.
  const events = asCatchUpEvents(rows);
  // Before the first view, the snapshot is acknowledged but not presented as news.
  return {
    mark: mark ? { at: mark.at } : null,
    events: mark ? events : [],
    snapshotIds: events.map((r) => r.id),
  };
}

/** The caller must authenticate and verify that eventIds came from its rendered snapshot. */
export async function initializeTodayCatchUp(
  db: AppDb,
  input: Reader & { eventIds: string[] },
): Promise<boolean> {
  const day = shopDayBounds(input.now, input.timeZone);
  return db.transaction(async (tx) => {
    const [mark] = await tx
      .insert(todayReadMarks)
      .values({
        shopId: input.shopId,
        personId: input.personId,
        dayStart: day.from,
        lastSeenAt: input.now,
      })
      .onConflictDoNothing()
      .returning({ id: todayReadMarks.id });
    if (!mark) return false;
    await writeAcknowledgements(tx, mark.id, input, day, input.eventIds);
    return true;
  });
}

export async function acknowledgeTodayCatchUp(
  db: AppDb,
  input: Reader & { eventIds: string[] },
): Promise<boolean> {
  const day = shopDayBounds(input.now, input.timeZone);
  return db.transaction(async (tx) => {
    const [mark] = await tx
      .update(todayReadMarks)
      .set({ lastSeenAt: sql`greatest(${todayReadMarks.lastSeenAt}, ${input.now})` })
      .where(
        and(
          eq(todayReadMarks.shopId, input.shopId),
          eq(todayReadMarks.personId, input.personId),
          eq(todayReadMarks.dayStart, day.from),
        ),
      )
      .returning({ id: todayReadMarks.id });
    if (!mark) return false;
    await writeAcknowledgements(tx, mark.id, input, day, input.eventIds);
    return true;
  });
}

async function writeAcknowledgements(
  db: Parameters<Parameters<AppDb["transaction"]>[0]>[0],
  markId: string,
  input: Reader,
  day: { from: Date; to: Date },
  eventIds: string[],
): Promise<void> {
  if (!eventIds.length) return;
  const rows = await db
    .select({ id: activityEventsAllAudiences.id })
    .from(activityEventsAllAudiences)

    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, activityEventsAllAudiences.tripId))
    .where(
      and(
        inArray(activityEventsAllAudiences.id, eventIds),
        eq(activityEventsAllAudiences.shopId, input.shopId),
        // Only a desk line is acknowledged: a client-sent id is never a mark
        // on the rest of the trail.
        deskLine(),
        eq(tripsWithDeleted.shopId, input.shopId),
        isNull(tripsWithDeleted.deletedAt),
        gte(tripsWithDeleted.startsAt, day.from),
        lt(tripsWithDeleted.startsAt, day.to),
        gte(activityEventsAllAudiences.occurredAt, day.from),
      ),
    )
    .orderBy(activityEventsAllAudiences.id)
    .for("key share", { of: activityEventsAllAudiences });
  if (rows.length)
    await db
      .insert(todayReadMarkEvents)
      .values(rows.map(({ id }) => ({ shopId: input.shopId, markId, eventId: id })))
      .onConflictDoNothing();
}
