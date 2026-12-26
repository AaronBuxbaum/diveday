import { asc, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  activityEvents,
  type bookings,
  includingRemoved,
  internalNotes,
  peopleWithRemoved,
  tripAssignments,
  type tripsWithDeleted,
} from "@/db/schema";
import { at } from "./clock";

/**
 * The desk's own paper trail on a departure — the Trip page's two halves
 * (`/shop/[shopSlug]/trips/[id]`): the private notes staff keep against
 * a diver's seat, and the append-only account of what has been done to the trip.
 *
 * Both tables were empty in every seeded shop, because both are written only by
 * something a *visitor* does — `addInternalNote` from the roster,
 * `recordTripActivity` from the trip page, `checkInBooking` from the counter.
 * So the surface that exists to answer "what has already happened to this
 * boat?" opened on "No activity yet", and the note affordance on the roster had
 * nothing behind it to show what a note even looks like.
 *
 * Written for **today's reef boat**, which is the departure a demo actually
 * opens. Notes and activity are pure annotation: neither is read by
 * `getBookingReadiness` or the Today queue, so today's exactly asserted
 * readiness counts and head counts are untouched by every row here. The live
 * manifest displays notes as crew context, but never uses them as a gate.
 *
 * Activity rows are the ones `addInternalNote` and `recordTripActivity` would
 * have written: a line per note, the departure going on the board, and one for
 * each of its real crew.
 *
 * Note **bodies** stay free text, because they are: a note is what a staffer
 * typed, and the product never chose those words.
 */

/**
 * A note against a seat, by index into today's reef roster. Dated in the shop's
 * own wall clock via `at` like every other seeded instant, so the trail moves
 * with `DIVEDAY_CLOCK` rather than drifting against it — and always yesterday
 * or earlier, since "today at 09:00" is in the future for anyone who opens the
 * demo before the boat leaves.
 */
const NOTE_PLANS: {
  rosterIndex: number;
  daysAgo: number;
  hour: number;
  body: (diver: string) => string;
}[] = [
  {
    rosterIndex: 2,
    daysAgo: 3,
    hour: 16,
    body: (diver) => `${diver} rang ahead — first boat dive in a while, wants a slow descent.`,
  },
  {
    rosterIndex: 4,
    daysAgo: 1,
    hour: 11,
    body: (diver) => `${diver} is bringing their own computer, so only the reg set is needed.`,
  },
  {
    rosterIndex: 6,
    daysAgo: 1,
    hour: 17,
    body: (diver) => `Parking sorted for ${diver}; they are meeting us at the fuel dock instead.`,
  },
];

export async function seedDeskTrail(
  db: DbExecutor,
  shopId: string,
  ctx: {
    /** Today's headline departure — the first trip the trips scenario seeded. */
    trip: typeof tripsWithDeleted.$inferSelect;
    /** Its roster, in the order the trip scenario booked it. */
    roster: (typeof bookings.$inferSelect)[];
    divers: (typeof peopleWithRemoved.$inferSelect)[];
    /** Who put the departure on the board and crewed it. */
    ownerId: string;
    /** The staffer who kept the notes. */
    actorPersonId: string;
  },
): Promise<void> {
  // Looked up rather than passed in: the trail is written in the actor's own
  // name, and the canonical demo and a minted one give their staff different
  // rows. Same reason `seedDemoSchedule` looks the instructor up by role.
  const staff = await db
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(inArray(peopleWithRemoved.id, [ctx.actorPersonId, ctx.ownerId]));
  const actor = staff.find((person) => person.id === ctx.actorPersonId);
  const owner = staff.find((person) => person.id === ctx.ownerId);
  if (!actor || !owner) return;
  const tripRoster = ctx.roster.filter((booking) => booking.tripId === ctx.trip.id);
  const diverName = (personId: string) =>
    ctx.divers.find((person) => person.id === personId)?.fullName ?? null;

  const noteRows = NOTE_PLANS.map((plan) => {
    const booking = tripRoster[plan.rosterIndex];
    if (!booking) return null;
    const diver = diverName(booking.personId);
    if (!diver) return null;
    return {
      shopId,
      personId: booking.personId,
      bookingId: booking.id,
      body: plan.body(diver),
      createdByPersonId: actor.id,
      createdAt: at(-plan.daysAgo, plan.hour, (plan.rosterIndex * 11) % 60),
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null);
  if (noteRows.length > 0) await db.insert(internalNotes).values(noteRows);

  // One activity line per note, the way `addInternalNote` writes them, plus the
  // trip-level work. Seeded in chronological order so `seq` — which is what
  // breaks the tie when the frozen clock gives two events the same instant —
  // records the order a reader should see them in.
  const noteEvents = noteRows.map((note) => ({
    shopId,
    tripId: ctx.trip.id,
    bookingId: note.bookingId,
    actorPersonId: actor.id,
    code: "note_added" as const,
    params: { actor: actor.fullName, diver: diverName(note.personId) ?? "" },
    occurredAt: note.createdAt,
  }));
  const crew = await db
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(tripAssignments)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .where(eq(tripAssignments.tripId, ctx.trip.id))
    .orderBy(asc(peopleWithRemoved.fullName));
  const byOwner = { shopId, tripId: ctx.trip.id, actorPersonId: owner.id };
  const added = {
    ...byOwner,
    code: "departure_added" as const,
    params: { actor: owner.fullName },
    occurredAt: at(-12, 9),
  };
  const crewed = crew.map((member, index) => ({
    ...byOwner,
    subjectPersonId: member.id,
    code: "crew_assigned" as const,
    params: { actor: owner.fullName, crew: member.fullName },
    occurredAt: at(-6, 14, index),
  }));
  const events = [added, ...crewed, ...noteEvents].sort(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
  );
  await db.insert(activityEvents).values(events);
}
