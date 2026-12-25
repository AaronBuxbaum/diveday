import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, rollCallEventsBothSubjects, tripsWithDeleted } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { countingShopContext } from "@/test/query-count";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { rollCallProjectionForDb } from "./roll-call-causal-store";

async function markSavedOffline(db: AppDb, shopId: string) {
  const trip = await insertTrip(db, shopId);
  const diver = await insertPerson(db, shopId);
  const seat = await insertBooking(db, { shopId, tripId: trip.id, personId: diver.id });
  const [staff] = await listStaff(db, shopId);
  if (!staff) throw new Error("demo staff missing");
  const [written] = await seedRollCallEvidence(db, {
    shopId,
    tripId: trip.id,
    bookingId: seat.id,
    recordedByPersonId: staff.person.id,
    status: "boarded",
    checkpoint: "after_dive_1",
    occurredAt: nowDate(),
  });
  if (!written) throw new Error("mark not written");
  const [captured] = await db
    .select({
      meeting: tripsWithDeleted.offlineMeetingGeneration,
      assignment: bookings.offlineAssignmentGeneration,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(eq(bookings.id, seat.id));
  if (!captured) throw new Error("seat missing");
  const [event] = await db
    .select()
    .from(rollCallEventsBothSubjects)
    .where(eq(rollCallEventsBothSubjects.id, written.id));
  if (!event) throw new Error("mark missing");
  return {
    event: {
      ...event,
      source: "offline" as const,
      offlineMeetingGeneration: captured.meeting,
      offlineAssignmentGeneration: captured.assignment,
    },
    day: 0,
  };
}

it("reads the live marks only for an offline mark that no longer stands, and never when handed them all", async () => {
  const log = await countingShopContext();
  const standing = await markSavedOffline(log.uncounted, log.shop.id);
  const stale = {
    ...standing,
    event: {
      ...standing.event,
      offlineAssignmentGeneration: standing.event.offlineAssignmentGeneration + 1,
    },
  };
  const markReads = async (row: typeof standing, allSubjectEvents: boolean) => {
    log.reset();
    const { recount } = await rollCallProjectionForDb(log.db, [row], { allSubjectEvents });
    return {
      reads: log.statements.filter((sql) => sql.includes('from "roll_call_events"')).length,
      recounts: recount.size,
    };
  };
  expect(await markReads(standing, false)).toEqual({ reads: 1, recounts: 0 });
  expect(await markReads(stale, false)).toEqual({ reads: 2, recounts: 1 });
  expect(await markReads(stale, true)).toEqual({ reads: 0, recounts: 1 });
});
