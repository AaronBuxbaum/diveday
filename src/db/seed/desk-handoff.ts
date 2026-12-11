import { and, eq, inArray, lt, max, ne } from "drizzle-orm";
import { getBookingReadiness } from "@/db/boarding/readiness";
import type { DbExecutor } from "@/db/client";
import { recordActivityRow, recordDeskLine } from "@/db/platform/operations";
import {
  activityEventsAllAudiences,
  bookingArrivalEvents,
  bookings as bookingsTable,
  includingDeleted,
  includingRemoved,
  people,
  peopleWithRemoved,
  personRoles,
  tripHelpRequests,
  tripReadMarks,
  tripsWithDeleted,
} from "@/db/schema";
import { recordTripChangeEvent } from "@/db/trips/trip-change-events";
import { nowDate } from "@/lib/time/clock";
import { tripArrivalSnapshot } from "@/lib/trips/trip-change-events";
import { at } from "./clock";

/**
 * **The morning handoff on today's reef boat** (delight report D42 with D27 folded in), plus the
 * two divers who said the crew
 * may know it is their first trip.
 *
 * Both are otherwise written only by something a *visitor* does — a check-in at
 * the counter, a walk-in seated, a diver tapping *Tell them* on their own
 * readiness link — so every seeded shop opened its manifest on a departure
 * nothing had ever happened to, and neither the strip nor the welcome word had
 * anything to be about.
 *
 * **What the demo shows, and what it cannot.** The owner's login (Dana Reyes)
 * is the reader: she carries a read mark stamped early this morning, and the
 * desk's acts after it are written by the lead instructor, so opening the
 * manifest shows the strip with something to say. The welcome cues are all
 * `first_trip`: the demo shop's history is a trailing quarter, so a two-year
 * gap cannot exist in it and the `returning` cue has no honest way to appear
 * here. Its words are pinned by `welcome-cue-labels.test.ts` instead.
 *
 * **Every line the strip says is true of the rows under it**. The strip used to be written as
 * annotation alone, so
 * the demo's manifest said "Priya Sharma and Tom Okafor have checked in."
 * directly above "0 of 11 people aboard" and Priya's row reading Blocked, and
 * "The meeting point moved." on a departure with no meeting point. Each act
 * here now writes what the real act writes: a check-in the seat, its arrival
 * trail and its activity line, and only for a seat readiness would let the
 * counter check in; the ask for a hand its `trip_help_requests` row; the moved
 * meeting point the departure's own columns and the diver-facing change
 * ledger. The strip's reader (`listCatchUpSince`) also drops a roster line
 * the roster no longer bears out, so the two cannot drift apart afterwards.
 *
 * Runs after every scenario that can block a diver on this boat, so the
 * readiness each check-in asks for is the readiness the roster will show.
 */

/** What the desk did after the owner last looked, in the order it happened. */
const DESK_PLANS: {
  kind: "arrival" | "seat_taken" | "help_request" | "meeting_point";
  rosterIndex: number | null;
  hour: number;
  minute: number;
}[] = [
  // Tom Okafor and June Park: two cleared divers no spec walks through the
  // counter itself (Priya, Diego and Lena are each a spec's own check-in).
  { kind: "arrival", rosterIndex: 1, hour: 6, minute: 22 },
  { kind: "arrival", rosterIndex: 4, hour: 6, minute: 28 },
  { kind: "seat_taken", rosterIndex: 5, hour: 6, minute: 35 },
  { kind: "help_request", rosterIndex: 3, hour: 6, minute: 41 },
  { kind: "meeting_point", rosterIndex: null, hour: 6, minute: 47 },
];

/**
 * Where the boat meets this morning: the shop's own marina, a different slip.
 * A label alone, so the address and the map stay the shop's own
 * (`meetingPointOf`).
 */
const DEMO_MEETING_POINT_LABEL = "Slip 4, the east dock";

/** When the reader last looked — the canvas's own "Since you looked at 6:10". */
const READ_MARK_HOUR = 6;
const READ_MARK_MINUTE = 10;

/** How many consented first-trip cues to leave on the boat. */
const WELCOME_CUE_SEATS = 2;

export async function seedDeskHandoff(
  db: DbExecutor,
  shopId: string,
  ctx: {
    /** Today's headline departure — the first trip the trips scenario seeded. */
    trip: typeof tripsWithDeleted.$inferSelect;
    /** Its roster, in the order the trip scenario booked it. */
    roster: (typeof bookingsTable.$inferSelect)[];
    /** The desk staffer whose acts these are. Never the reader below. */
    actorPersonId: string;
  },
): Promise<void> {
  const tripRoster = ctx.roster.filter((booking) => booking.tripId === ctx.trip.id);
  if (tripRoster.length === 0) return;

  // The reader is looked up by role rather than passed in, for the same reason
  // `seedDeskTrail` looks its actor up: a minted demo shop and the canonical
  // one give their staff different rows, and the strip is only visible to
  // somebody who has a mark.
  const [reader] = await db
    .select({ id: people.id })
    .from(people)
    .innerJoin(personRoles, eq(people.id, personRoles.personId))
    .where(and(eq(people.shopId, shopId), eq(personRoles.role, "owner")))
    .limit(1);
  if (!reader || reader.id === ctx.actorPersonId) return;

  // The reader's mark sits behind the desk's acts below and after every line
  // an earlier scenario wrote on this boat: the strip reads desk lines from
  // the shop's whole trail, so a mark of zero would replay them.
  const [before] = await db
    .select({ seq: max(activityEventsAllAudiences.seq) })
    .from(activityEventsAllAudiences)
    .where(
      and(
        eq(activityEventsAllAudiences.shopId, shopId),
        eq(activityEventsAllAudiences.tripId, ctx.trip.id),
      ),
    );

  for (const plan of DESK_PLANS) {
    const occurredAt = at(0, plan.hour, plan.minute);
    if (plan.kind === "meeting_point") {
      await moveMeetingPoint(db, shopId, ctx.trip, ctx.actorPersonId, occurredAt);
      continue;
    }
    const booking = plan.rosterIndex === null ? undefined : tripRoster[plan.rosterIndex];
    if (!booking) continue;
    if (plan.kind === "arrival") {
      await checkIn(db, shopId, booking, ctx.actorPersonId, occurredAt);
      continue;
    }
    if (plan.kind === "help_request") {
      // The diver's own ask on their link: no staff actor, so it is news to
      // every staffer including the desk (`recordHelpRequest`).
      await db.insert(tripHelpRequests).values({
        shopId,
        tripId: ctx.trip.id,
        bookingId: booking.id,
        kind: "carry_gear",
        status: "requested",
        createdAt: occurredAt,
        updatedAt: occurredAt,
      });
      await recordDeskLine(db, {
        shopId,
        tripId: ctx.trip.id,
        code: "desk_help_request",
        bookingId: booking.id,
        subjectPersonId: booking.personId,
        occurredAt,
      });
      continue;
    }
    // A seat taken is the line seating writes (`seatDiver`), which the strip reads.
    const names = await db
      .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
      .from(includingRemoved(peopleWithRemoved))
      .where(
        and(
          eq(peopleWithRemoved.shopId, shopId),
          inArray(peopleWithRemoved.id, [ctx.actorPersonId, booking.personId]),
        ),
      );
    const nameOf = (id: string) => names.find((row) => row.id === id)?.fullName ?? "";
    await recordActivityRow(db, {
      shopId,
      tripId: ctx.trip.id,
      bookingId: booking.id,
      subjectPersonId: booking.personId,
      actorPersonId: ctx.actorPersonId,
      code: "seat_added",
      params: { actor: nameOf(ctx.actorPersonId), diver: nameOf(booking.personId) },
      occurredAt,
    });
  }

  // The sequence read before the desk acted, so the mark is behind all of
  // them and nothing else. The stamp is what the strip's label reads, and it
  // is the one thing here that has to be a wall-clock time in the shop's own
  // zone.
  await db
    .insert(tripReadMarks)
    .values({
      shopId,
      tripId: ctx.trip.id,
      personId: reader.id,
      lastSeenSeq: before?.seq ?? 0,
      lastSeenAt: at(0, READ_MARK_HOUR, READ_MARK_MINUTE),
    })
    .onConflictDoNothing();

  // The welcome word. Which seats get it is *derived* rather than
  // listed: a diver whose only prior booking is one of the trailing quarter's
  // would read as a return after zero years, which renders nothing — so the
  // seed asks who has genuinely never been on one of this shop's boats and
  // stamps the first couple of those.
  const priorPersonIds = new Set(
    (
      await db
        .selectDistinct({ personId: bookingsTable.personId })
        .from(bookingsTable)
        .innerJoin(
          includingDeleted(tripsWithDeleted),
          eq(tripsWithDeleted.id, bookingsTable.tripId),
        )
        .where(
          and(
            eq(bookingsTable.shopId, shopId),
            ne(bookingsTable.tripId, ctx.trip.id),
            ne(bookingsTable.status, "cancelled"),
            lt(tripsWithDeleted.startsAt, nowDate()),
          ),
        )
    ).map((row) => row.personId),
  );
  const firstTimerBookingIds = tripRoster
    .filter((booking) => !priorPersonIds.has(booking.personId))
    .slice(0, WELCOME_CUE_SEATS)
    .map((booking) => booking.id);
  if (firstTimerBookingIds.length > 0) {
    await db
      .update(bookingsTable)
      .set({ welcomeSharedAt: at(-1, 19, 40) })
      .where(
        and(eq(bookingsTable.shopId, shopId), inArray(bookingsTable.id, firstTimerBookingIds)),
      );
  }
}

/**
 * A counter check-in, written the way `checkInBooking` writes one: the seat's
 * status, the arrival trail under it, and the activity line the crew's
 * catch-up strip also reads. Only for a seat readiness clears, which is the counter's own
 * refusal; a seat it would refuse is left booked and says nothing.
 *
 * Written directly rather than through `checkInBooking`, which takes the
 * app's pool for its transaction while the seed runs on a plain executor (the
 * same reason `course-inquiries.ts` gives).
 */
async function checkIn(
  db: DbExecutor,
  shopId: string,
  booking: typeof bookingsTable.$inferSelect,
  actorPersonId: string,
  occurredAt: Date,
): Promise<void> {
  if (booking.status !== "booked") return;
  const readiness = await getBookingReadiness(db, shopId, booking.id);
  if (readiness?.status !== "ready") return;
  const [diver] = await db
    .select({ fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(eq(peopleWithRemoved.id, booking.personId))
    .limit(1);
  if (!diver) return;
  await db
    .update(bookingsTable)
    .set({ runningLateAt: null })
    .where(and(eq(bookingsTable.id, booking.id), eq(bookingsTable.shopId, shopId)));
  await db.insert(bookingArrivalEvents).values({
    shopId,
    tripId: booking.tripId,
    bookingId: booking.id,
    recordedByPersonId: actorPersonId,
    status: "arrived",
    occurredAt,
  });
  await recordActivityRow(db, {
    shopId,
    tripId: booking.tripId,
    bookingId: booking.id,
    subjectPersonId: booking.personId,
    actorPersonId,
    code: "counter_check_in",
    params: { diver: diver.fullName },
    occurredAt,
  });
}

/**
 * The meeting point moved, written the way a Details save writes it
 * (`editTrip`): the departure's own columns, the diver-facing change ledger
 * and the crew's catch-up line, so `/ready`, every message and the manifest
 * agree about where the boat is.
 */
async function moveMeetingPoint(
  db: DbExecutor,
  shopId: string,
  trip: typeof tripsWithDeleted.$inferSelect,
  actorPersonId: string,
  occurredAt: Date,
): Promise<void> {
  const [moved] = await db
    .update(tripsWithDeleted)
    .set({ meetingPointLabel: DEMO_MEETING_POINT_LABEL })
    .where(and(eq(tripsWithDeleted.id, trip.id), eq(tripsWithDeleted.shopId, shopId)))
    .returning();
  if (!moved) return;
  await recordTripChangeEvent(db, {
    shopId,
    tripId: trip.id,
    kind: "meeting_point",
    source: "shop",
    beforeValue: tripArrivalSnapshot(trip),
    afterValue: tripArrivalSnapshot(moved),
    actorPersonId,
    occurredAt,
  });
  await recordDeskLine(db, {
    shopId,
    tripId: trip.id,
    code: "desk_meeting_point",
    actorPersonId,
    occurredAt,
  });
}
