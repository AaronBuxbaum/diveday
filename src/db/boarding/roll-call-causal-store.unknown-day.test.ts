import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, rollCallEventsBothSubjects, tripAssignments, trips } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { seedOperationalTrust } from "@/test/shop-facts/operational-trust";
import { recountKey, rollCallProjectionForDb } from "./roll-call-causal-store";

const ctx = fileScopedShopContext();

async function missingOnAnOldCopyThenCountedAboard(role: "diver" | "crew") {
  const { db, shop } = ctx;
  const { tripId, seats, crewId } = await seedOperationalTrust(db, shop, "capacity", nowDate());
  const [actor] = await listStaff(db, shop.id);
  const bookingId = seats[0]?.bookingId;
  const [trip] = await db.select().from(trips).where(eq(trips.id, tripId));
  const [seat] = await db
    .select()
    .from(bookings)
    .where(eq(bookings.id, bookingId ?? ""));
  const [crew] = await db
    .select()
    .from(tripAssignments)
    .where(and(eq(tripAssignments.tripId, tripId), eq(tripAssignments.personId, crewId)));
  if (!actor || !trip || !seat || !crew) throw new Error("the fixture has no subject to count");
  const mark = {
    shopId: shop.id,
    tripId,
    recordedByPersonId: actor.person.id,
    checkpoint: "after_dive_1" as const,
    occurredAt: nowDate(),
    ...(role === "diver"
      ? {
          subjectKind: "seat" as const,
          bookingId: seat.id,
          offlineAssignmentGeneration: seat.offlineAssignmentGeneration,
        }
      : {
          subjectKind: "crew" as const,
          crewPersonId: crewId,
          offlineCrewAssignmentId: crew.offlineIncarnation,
        }),
  };
  const [stale] = await seedRollCallEvidence(db, {
    ...mark,
    status: "not_boarded",
    source: "offline",
    offlineMeetingGeneration: trip.offlineMeetingGeneration - 1,
  });
  const [written] = await seedRollCallEvidence(db, {
    ...mark,
    status: "boarded",
    source: "live",
    offlineMeetingGeneration: trip.offlineMeetingGeneration,
  });
  if (!stale || !written) throw new Error("the evidence was not written");
  const [counted] = await db
    .update(rollCallEventsBothSubjects)
    .set({ captureContext: { ...written.captureContext, liveRecountVerified: true } })
    .where(eq(rollCallEventsBothSubjects.id, written.id))
    .returning();
  if (!counted) throw new Error("the live count was not written");
  const undo = async () => {
    const [undone] = await seedRollCallEvidence(db, {
      ...mark,
      status: "cleared",
      source: "live",
      offlineMeetingGeneration: trip.offlineMeetingGeneration,
    });
    if (!undone) throw new Error("the later undo was not written");
    return undone;
  };
  return { db, stale, counted, undo };
}

describe.each(["diver", "crew"] as const)("a %s's proven live count", (role) => {
  it("answers today's checkpoint while an earlier mark of unknown day stays for review", async () => {
    const { db, stale, counted } = await missingOnAnOldCopyThenCountedAboard(role);

    const { rows, recount } = await rollCallProjectionForDb(db, [
      { event: stale, day: -1 },
      { event: counted, day: 0 },
    ]);

    expect(recount).toEqual(new Set([recountKey(stale, -1), `current:${recountKey(counted, 0)}`]));
    expect(rows.map(({ event }) => event.id)).toEqual([counted.id]);
  });

  it("settles nothing once a later mark took the count back, in whatever order they are read", async () => {
    const { db, stale, counted, undo } = await missingOnAnOldCopyThenCountedAboard(role);
    const marks = [
      { event: stale, day: 0 },
      { event: counted, day: 0 },
      { event: await undo(), day: 0 },
    ];
    for (const rows of [marks, marks.toReversed()]) {
      const { recount } = await rollCallProjectionForDb(db, rows, { allSubjectEvents: true });
      expect(recount).toEqual(new Set([recountKey(stale, 0)]));
    }
  });

  it("leaves nothing for review when the earlier mark's day is known", async () => {
    const { db, stale, counted } = await missingOnAnOldCopyThenCountedAboard(role);

    const { rows, recount } = await rollCallProjectionForDb(db, [
      { event: stale, day: 0 },
      { event: counted, day: 0 },
    ]);

    expect(recount).toEqual(new Set());
    expect(rows.map(({ event }) => event.id)).toEqual([counted.id]);
  });
});
