import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  bookings,
  rollCallEventsBothSubjects,
  tripAssignments,
  tripsWithDeleted,
} from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { ensureTripAssignment } from "@/test/rows";
import {
  type RollCallCausalSubject,
  refreshCausalRollCall,
  rollCallProjectionForDb,
} from "./roll-call-causal-store";

const ctx = fileScopedShopContext();
const MINUTE_MS = 60_000;
const STALE_GENERATION = 999;

async function reefWithCrew(db: AppDb, shopId: string) {
  const reef = (await upcomingTripsWithCounts(db, shopId, new Date(0))).find((trip) =>
    trip.title.startsWith("Two-Tank Reef — Molasses"),
  );
  const [seat] = reef ? await getTripRoster(db, shopId, reef.id) : [];
  const [staff] = await listStaff(db, shopId);
  if (!reef || !seat || !staff) throw new Error("demo reef trip, seat or staff missing");
  await ensureTripAssignment(db, { shopId: shopId, tripId: reef.id, personId: staff.person.id });
  const [trip] = await db
    .select({ meeting: tripsWithDeleted.offlineMeetingGeneration })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.id, reef.id));
  const [booking] = await db
    .select({ assignment: bookings.offlineAssignmentGeneration })
    .from(bookings)
    .where(eq(bookings.id, seat.booking.id));
  const [assignment] = await db
    .select({ incarnation: tripAssignments.offlineIncarnation })
    .from(tripAssignments)
    .where(and(eq(tripAssignments.tripId, reef.id), eq(tripAssignments.personId, staff.person.id)));
  if (!trip || !booking || !assignment) throw new Error("generation fixture missing");
  return {
    tripId: reef.id,
    bookingId: seat.booking.id,
    staffId: staff.person.id,
    meeting: trip.meeting,
    seatGeneration: booking.assignment,
    crewIncarnation: assignment.incarnation,
  };
}

type Kind = "seat" | "crew";

async function fixture(kind: Kind) {
  const { db, shop } = ctx;
  const reef = await reefWithCrew(db, shop.id);
  const base = {
    shopId: shop.id,
    tripId: reef.tripId,
    recordedByPersonId: reef.staffId,
    subjectKind: kind,
    ...(kind === "seat" ? { bookingId: reef.bookingId } : { crewPersonId: reef.staffId }),
  };
  const savedAt = new Date(nowMs() - 10 * MINUTE_MS);
  const staleOffline = () =>
    seedRollCallEvidence(db, {
      ...base,
      status: "boarded",
      source: "offline",
      clientEventId: crypto.randomUUID(),
      offlineSnapshotSavedAt: kind === "seat" ? savedAt : null,
      offlineMeetingGeneration: STALE_GENERATION,
      offlineAssignmentGeneration: kind === "seat" ? STALE_GENERATION : null,
      offlineCrewAssignmentId: null,
      occurredAt: new Date(savedAt.getTime() + MINUTE_MS),
    }).then(([event]) => event);
  const currentOffline = () =>
    seedRollCallEvidence(db, {
      ...base,
      status: "boarded",
      source: "offline",
      clientEventId: crypto.randomUUID(),
      offlineSnapshotSavedAt: kind === "seat" ? savedAt : null,
      offlineMeetingGeneration: reef.meeting,
      offlineAssignmentGeneration: kind === "seat" ? reef.seatGeneration : null,
      offlineCrewAssignmentId: kind === "crew" ? reef.crewIncarnation : null,
      occurredAt: new Date(savedAt.getTime() + MINUTE_MS),
    }).then(([event]) => event);
  const live = () =>
    seedRollCallEvidence(db, { ...base, status: "boarded", occurredAt: nowDate() }).then(
      ([event]) => event,
    );
  const verifiedLive = () =>
    seedRollCallEvidence(db, {
      ...base,
      status: "boarded",
      occurredAt: nowDate(),
      offlineMeetingGeneration: reef.meeting,
      offlineAssignmentGeneration: kind === "seat" ? reef.seatGeneration : null,
      offlineCrewAssignmentId: kind === "crew" ? reef.crewIncarnation : null,
    }).then(([event]) => event);
  const causalSubject: RollCallCausalSubject = {
    shopId: shop.id,
    tripId: reef.tripId,
    checkpoint: "departure",
    ...(kind === "seat" ? { bookingId: reef.bookingId } : { personId: reef.staffId }),
  };
  return { db, causalSubject, staleOffline, currentOffline, live, verifiedLive };
}

describe.each(["seat", "crew"] as const)("a %s's stale offline mark", (kind) => {
  it("is found beside the live mark and sends the subject to a recount", async () => {
    const { db, staleOffline, live } = await fixture(kind);
    const liveMark = await live();
    await staleOffline();
    if (!liveMark) throw new Error("live mark missing");
    const projection = await rollCallProjectionForDb(db, [{ event: liveMark, day: 0 }]);
    expect(projection.recount.size).toBe(1);
    expect(projection.rows).toEqual([]);
  });

  it("is found though it names no meeting day", async () => {
    const { db, staleOffline, live } = await fixture(kind);
    const liveMark = await live();
    const stale = await staleOffline();
    if (!liveMark || !stale) throw new Error("marks missing");
    await db
      .update(rollCallEventsBothSubjects)
      .set({ meetingDay: null })
      .where(eq(rollCallEventsBothSubjects.id, stale.id));
    const projection = await rollCallProjectionForDb(db, [{ event: liveMark, day: 0 }]);
    expect(projection.recount.size).toBe(1);
  });

  it("stops asking for a recount once a later live mark names the current generation", async () => {
    const { db, staleOffline, verifiedLive } = await fixture(kind);
    const stale = await staleOffline();
    await verifiedLive();
    if (!stale) throw new Error("stale mark missing");
    const projection = await rollCallProjectionForDb(db, [{ event: stale, day: 0 }]);
    expect(projection.recount.size).toBe(0);
  });

  it("keeps a current offline mark that no recount covers", async () => {
    const { db, currentOffline } = await fixture(kind);
    const mark = await currentOffline();
    if (!mark) throw new Error("offline mark missing");
    const projection = await rollCallProjectionForDb(db, [{ event: mark, day: 0 }]);
    expect(projection.rows.map((row) => row.event.id)).toEqual([mark.id]);
  });
});

describe.each(["seat", "crew"] as const)("refreshing a %s's marks", (kind) => {
  it("fills the day and the projection of the latest mark", async () => {
    const { db, causalSubject, live } = await fixture(kind);
    const mark = await live();
    if (!mark) throw new Error("live mark missing");
    const { id } = mark;
    await db
      .update(rollCallEventsBothSubjects)
      .set({
        meetingDay: null,
        status: "not_boarded",
        statementStatus: "boarded",
        causalFrontier: [],
      })
      .where(eq(rollCallEventsBothSubjects.id, id));
    await refreshCausalRollCall(db, causalSubject);
    const [after] = await db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.id, id));
    expect(after).toMatchObject({ meetingDay: 0, status: "boarded", statementStatus: "boarded" });
    expect(after?.causalFrontier).toHaveLength(1);
  });
});
