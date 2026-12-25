// @vitest-environment node
import { and, asc, eq, ne } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as bookingCapabilitiesModule from "@/db/bookings/booking-capabilities";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  selfCancelBooking,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  activityEvents,
  bookingCapabilities,
  bookings,
  rollCallEventsBothSubjects,
  shops,
  tripAssignments,
  tripScheduleDays,
  tripStageEvents,
  tripsWithDeleted,
} from "@/db/schema";
import { type SeedRollCallEvidenceInput, seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  ensureTripAssignment,
  insertBooking,
  insertPerson,
  insertStaff,
  insertTrip,
} from "@/test/rows";
import {
  aboardAtSeaBookingIds,
  departureMayBeAtSea,
  departuresMayBeAtSea,
  heldAtTheDoor,
} from "./aboard-at-sea";
import { crewSubject } from "./roll-call-subject";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
// The lock order against the rail's tap is raced in `seat-lock-order.postgres.test.ts`.
const ctx = fileScopedShopContext();

async function seededContext() {
  const { db, shop } = ctx;
  const open = (await upcomingTripsWithCounts(db, shop.id)).find(
    (t) => t.title === "Two-Tank Reef — Christ of the Abyss",
  );
  if (!open) throw new Error("expected seeded trip missing");
  return { db, shop, open };
}

async function bookVisitor(db: AppDb, shopId: string, tripId: string) {
  return createBooking(db, {
    actor: "staff",
    shopId,
    tripId,
    fullName: "Nora Quinn",
    email: "nora@example.com",
  });
}

/**
 * **A diver marked aboard a boat that has left cannot be removed** (H-20261015-aboard-diver-removal-at).
 * A cancelled booking is nobody to every roll-call reader, so a wrong-row tap
 * at the desk would drop a person on the water from the count. Each refusal
 * asserts the seat, its capabilities, the crew's catch-up strip and the roll
 * call are all as they were, not merely that the outcome reads as a refusal.
 */
describe("cancelBooking refuses a diver marked aboard at sea (H-20261015-aboard-diver-removal-at)", () => {
  const HOUR = 60 * 60 * 1000;

  async function sail(db: AppDb, tripId: string, hoursAgo = 2) {
    const departed = new Date(nowMs() - hoursAgo * HOUR);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 4 * HOUR) })
      .where(eq(tripsWithDeleted.id, tripId));
  }

  async function mark(
    db: AppDb,
    seat: { shopId: string; tripId: string; bookingId: string },
    status: "boarded" | "not_boarded" | "cleared",
    minutesAgo: number,
    checkpoint: RollCallCheckpoint = "departure",
    observesPrevious = false,
  ) {
    const [recorder] = await listStaff(db, seat.shopId);
    if (!recorder) throw new Error("seeded staff missing");
    await seedRollCallEvidence(
      db,
      {
        ...seat,
        recordedByPersonId: recorder.person.id,
        status,
        checkpoint,
        occurredAt: new Date(nowMs() - minutesAgo * 60 * 1000),
      },
      { observesPrevious },
    );
  }

  async function aboardSeat() {
    const { db, shop, open } = await seededContext();
    const booked = await bookVisitor(db, shop.id, open.id);
    if (!booked.ok) throw new Error("setup booking failed");
    const issued = await bookingCapabilitiesModule.issueBookingCapability(db, {
      shopId: shop.id,
      bookingId: booked.bookingId,
      purpose: "readiness",
    });
    if (!issued) throw new Error("setup capability failed");
    const seat = { shopId: shop.id, tripId: open.id, bookingId: booked.bookingId };
    return { db, shop, open, seat };
  }

  async function bookAnother(db: AppDb, shopId: string, tripId: string) {
    const booked = await createBooking(db, {
      actor: "staff",
      shopId,
      tripId,
      fullName: "Otto Second",
      email: "otto-second@example.com",
    });
    if (!booked.ok) throw new Error("setup booking failed");
    return booked;
  }

  async function untouched(db: AppDb, bookingId: string) {
    const [row] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(row?.status).toBe("booked");
    const [capability] = await db
      .select()
      .from(bookingCapabilities)
      .where(eq(bookingCapabilities.bookingId, bookingId));
    expect(capability?.revokedAt).toBeNull();
    const released = await db
      .select({ id: activityEvents.id })
      .from(activityEvents)
      .where(
        and(eq(activityEvents.bookingId, bookingId), eq(activityEvents.code, "desk_seat_released")),
      );
    expect(released).toEqual([]);
  }

  async function rollCallOf(db: AppDb, bookingId: string) {
    return db
      .select({
        status: rollCallEventsBothSubjects.status,
        checkpoint: rollCallEventsBothSubjects.checkpoint,
      })
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.bookingId, bookingId))
      .orderBy(asc(rollCallEventsBothSubjects.seq));
  }

  it("refuses to remove a diver boarded at the dock once the boat has sailed", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);
    await mark(db, seat, "boarded", 90);
    const before = await rollCallOf(db, seat.bookingId);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
    expect(await rollCallOf(db, seat.bookingId)).toEqual(before);
    expect((await getTripRoster(db, seat.shopId, open.id)).map((r) => r.booking.id)).toContain(
      seat.bookingId,
    );
  });

  it("refuses inside the first hour once the crew have said the boat is underway", async () => {
    const { db, open, seat } = await aboardSeat();
    // Left 20 minutes ago: `hasSailed` still says no, the crew's word says yes.
    await sail(db, open.id, 1 / 3);
    await mark(db, seat, "boarded", 25);
    const [recorder] = await listStaff(db, seat.shopId);
    if (!recorder) throw new Error("seeded staff missing");
    await db.insert(tripStageEvents).values({
      shopId: seat.shopId,
      tripId: open.id,
      stage: "underway",
      recordedByPersonId: recorder.person.id,
    });

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
  });

  it("refuses a diver counted back aboard after a dive, whatever the dock said", async () => {
    const { db, open, seat } = await aboardSeat();
    // Picked up at the second site: never boarded at the dock.
    await mark(db, seat, "not_boarded", 60);
    await mark(db, seat, "boarded", 10, "after_dive_1");

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
    expect(open.id).toBe(seat.tripId);
  });

  it("refuses a diver boarded at the dock and since marked not back aboard", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);
    await mark(db, seat, "boarded", 90);
    await mark(db, seat, "not_boarded", 10, "after_dive_1");

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
  });

  it("refuses the diver's own link and keeps a party seat aboard with the crew", async () => {
    const { db, shop, open } = await seededContext();
    const party = await createBookingParty(
      db,
      ["Lena Party", "Kid Party"].map((fullName, index) => ({
        actor: "public" as const,
        shopId: shop.id,
        tripId: open.id,
        fullName,
        ...(index === 0 ? { email: "lena-party@example.com" } : {}),
      })),
    );
    if (!party.ok) throw new Error("setup party failed");
    const [lead, kid] = party.bookings.map((seat) => seat.bookingId);
    if (!lead || !kid) throw new Error("setup party failed");
    // Left 20 minutes ago, the crew said so, and counted the child aboard.
    await sail(db, open.id, 1 / 3);
    await mark(db, { shopId: shop.id, tripId: open.id, bookingId: kid }, "boarded", 25);
    const [recorder] = await listStaff(db, shop.id);
    if (!recorder) throw new Error("seeded staff missing");
    await db.insert(tripStageEvents).values({
      shopId: shop.id,
      tripId: open.id,
      stage: "underway",
      recordedByPersonId: recorder.person.id,
    });

    // The child's own link is refused as the departed boat it is.
    expect(await selfCancelBooking(db, { shopId: shop.id, bookingId: kid })).toEqual({
      ok: false,
      reason: "trip_departed",
    });
    // The lead was never counted aboard, so their own seat goes; the child the
    // crew counted onto the boat stays on it.
    expect(
      await selfCancelBooking(db, { shopId: shop.id, bookingId: lead, withUnclaimedParty: true }),
    ).toEqual({
      ok: true,
      party: { cancelled: [], stayed: [{ bookingId: kid, seatName: "Kid Party" }] },
    });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, kid));
    expect(row?.status).toBe("booked");
  });

  it("refuses inside the first hour on the dock's word alone, with no stage tapped", async () => {
    const { db, open, seat } = await aboardSeat();
    // Left 20 minutes ago: `hasSailed` still says no, and nobody tapped a stage.
    await sail(db, open.id, 1 / 3);
    await mark(db, seat, "boarded", 25);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
  });

  it("refuses a diver marked not back aboard whom the dock never counted", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);
    await mark(db, seat, "not_boarded", 10, "after_dive_1");

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
  });

  it("refuses a diver marked not back aboard after the dock's tap was cleared", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);
    await mark(db, seat, "boarded", 90);
    await mark(db, seat, "cleared", 80);
    await mark(db, seat, "not_boarded", 10, "after_dive_1");

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
  });

  it("refuses a seat nobody spoke for once the boat has sailed: it counts as carried", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "uncounted",
    });
    await untouched(db, seat.bookingId);
  });

  it("keeps refusing after the boat is home: the seat sailed", async () => {
    const { db, open, seat } = await aboardSeat();
    const other = await bookAnother(db, seat.shopId, open.id);
    // Left three days ago and home the same afternoon.
    await sail(db, open.id, 72);
    await mark(db, seat, "boarded", 72 * 60);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    expect(await cancelBooking(db, seat.shopId, other.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "uncounted",
    });
    await untouched(db, seat.bookingId);
  });

  it("still removes a seat nobody spoke for before the boat has sailed", async () => {
    const { db, open, seat } = await aboardSeat();
    // Past its time by 20 minutes, still inside the late-arrival hour.
    await sail(db, open.id, 1 / 3);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({
      ok: true,
      booking: { id: seat.bookingId, previousStatus: "booked" },
    });
    const [row] = await db.select().from(bookings).where(eq(bookings.id, seat.bookingId));
    expect(row?.status).toBe("cancelled");
  });

  it("still removes a seat the desk marked a no-show once the boat has sailed", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, seat.bookingId));

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({ ok: true });
  });

  it("still removes a diver the crew marked as never leaving the dock", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);
    await mark(db, seat, "not_boarded", 90);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({ ok: true });
  });

  it("removes a diver once the crew mark them ashore, but not once they merely undo the tap", async () => {
    const { db, open, seat } = await aboardSeat();
    const other = await bookAnother(db, seat.shopId, open.id);
    await sail(db, open.id);
    await mark(db, seat, "boarded", 90);
    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({ ok: false });

    await mark(db, seat, "not_boarded", 5, "departure", true);
    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({ ok: true });

    const otherSeat = { ...seat, bookingId: other.bookingId };
    await mark(db, otherSeat, "boarded", 90);
    await mark(db, otherSeat, "cleared", 5);
    // Undone is silence, and a silent seat on a sailed departure was carried.
    expect(await cancelBooking(db, seat.shopId, other.bookingId)).toMatchObject({ ok: false });
  });

  it("still removes a diver boarded at the dock of a boat that has not left", async () => {
    const { db, seat } = await aboardSeat();
    await mark(db, seat, "boarded", 5);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({ ok: true });
  });

  it("reads the crew's newest stage, so a mis-tapped Underway taken back to Boarding does not refuse", async () => {
    const { db, open, seat } = await aboardSeat();
    await mark(db, seat, "boarded", 5);
    const [recorder] = await listStaff(db, seat.shopId);
    if (!recorder) throw new Error("seeded staff missing");
    const at = nowMs();
    await db.insert(tripStageEvents).values([
      {
        shopId: seat.shopId,
        tripId: open.id,
        stage: "underway",
        recordedByPersonId: recorder.person.id,
        recordedAt: new Date(at - 2 * 60 * 1000),
      },
      {
        shopId: seat.shopId,
        tripId: open.id,
        stage: "boarding",
        recordedByPersonId: recorder.person.id,
        recordedAt: new Date(at - 60 * 1000),
      },
    ]);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({ ok: true });
  });

  it("answers the roster's question with the same rule, for the whole departure", async () => {
    const { db, open, seat } = await aboardSeat();
    const other = await bookAnother(db, seat.shopId, open.id);
    const third = await createBooking(db, {
      actor: "staff",
      shopId: seat.shopId,
      tripId: open.id,
      fullName: "Uma Unspoken",
      email: "uma-unspoken@example.com",
    });
    if (!third.ok) throw new Error("setup booking failed");
    await sail(db, open.id);
    await mark(db, seat, "boarded", 90);
    await mark(db, { ...seat, bookingId: other.bookingId }, "not_boarded", 90);

    const aboard = await aboardAtSeaBookingIds(db, {
      shopId: seat.shopId,
      tripId: open.id,
      now: nowDate(),
    });
    // The unspoken-for seat counts as carried; the one the dock left ashore does not.
    expect(aboard.has(seat.bookingId)).toBe(true);
    expect(aboard.has(third.bookingId)).toBe(true);
    expect(aboard.has(other.bookingId)).toBe(false);
    // Another shop asking about this departure hears nothing.
    const [elsewhere] = await db
      .select({ id: shops.id })
      .from(shops)
      .where(ne(shops.id, seat.shopId))
      .limit(1);
    if (elsewhere) {
      const foreign = await aboardAtSeaBookingIds(db, {
        shopId: elsewhere.id,
        tripId: open.id,
        now: nowDate(),
      });
      expect(foreign.size).toBe(0);
    }
  });

  // ── Second review (dde-3) ────────────────────────────────────────────────

  async function crewSeat(db: AppDb, shopId: string, tripId: string, assigned = true) {
    const [staffer] = await listStaff(db, shopId);
    if (!staffer) throw new Error("seeded staff missing");
    if (assigned) {
      await ensureTripAssignment(db, { shopId: shopId, tripId, personId: staffer.person.id });
    }
    const seat = await insertBooking(
      db,
      { shopId, tripId, personId: staffer.person.id },
      { status: "booked" },
    );
    return { personId: staffer.person.id, bookingId: seat.id };
  }

  async function markCrew(
    db: AppDb,
    crew: { shopId: string; tripId: string; personId: string },
    status: "boarded" | "not_boarded" | "cleared",
    minutesAgo: number,
    checkpoint: RollCallCheckpoint = "departure",
  ) {
    await seedRollCallEvidence(db, {
      shopId: crew.shopId,
      tripId: crew.tripId,
      ...crewSubject(crew.personId),
      recordedByPersonId: crew.personId,
      status,
      checkpoint,
      occurredAt: new Date(nowMs() - minutesAgo * 60 * 1000),
    });
  }

  it("refuses a dock-boarded diver marked not back aboard on a boat taken out early, no stage tapped", async () => {
    // The boat left before its time; the crew counted the dock and then the
    // first dive. An after-dive checkpoint is never taken at the dock.
    const { db, seat } = await aboardSeat();
    await mark(db, seat, "boarded", 120);
    await mark(db, seat, "not_boarded", 10, "after_dive_1");

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "on_the_water",
    });
    await untouched(db, seat.bookingId);
  });

  it("refuses a dock-boarded diver on an early boat once anyone, crew included, has an after-dive result", async () => {
    const { db, open, seat } = await aboardSeat();
    await mark(db, seat, "boarded", 60);
    const crew = await crewSeat(db, seat.shopId, open.id);
    await markCrew(
      db,
      { shopId: seat.shopId, tripId: open.id, personId: crew.personId },
      "boarded",
      5,
      "after_dive_1",
    );

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({
      ok: false,
      hold: "on_the_water",
    });
  });

  it("fails closed on an after-dive tap the crew undid: the boat still left", async () => {
    const { db, open, seat } = await aboardSeat();
    const other = await bookAnother(db, seat.shopId, open.id);
    await mark(db, seat, "boarded", 60);
    const otherSeat = { ...seat, bookingId: other.bookingId };
    await mark(db, otherSeat, "boarded", 20, "after_dive_1");
    await mark(db, otherSeat, "cleared", 15, "after_dive_1");

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({
      ok: false,
      hold: "on_the_water",
    });
  });

  it("says why each seat is held: on the water, or never counted at the dock", async () => {
    const { db, open, seat } = await aboardSeat();
    const other = await bookAnother(db, seat.shopId, open.id);
    await sail(db, open.id);
    await mark(db, seat, "boarded", 90);

    const held = await aboardAtSeaBookingIds(db, {
      shopId: seat.shopId,
      tripId: open.id,
      now: nowDate(),
    });
    expect(held.get(seat.bookingId)).toBe("on_the_water");
    expect(held.get(other.bookingId)).toBe("uncounted");
    const only = (bookingIds: string[]) =>
      aboardAtSeaBookingIds(db, {
        shopId: seat.shopId,
        tripId: open.id,
        now: nowDate(),
        bookingIds,
      });
    expect(await only([other.bookingId])).toEqual(new Map([[other.bookingId, "uncounted"]]));
    expect(await only([])).toEqual(new Map());
    expect(await cancelBooking(db, seat.shopId, other.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "uncounted",
    });
  });

  it("tells the diver's own door only in the hour between the scheduled time and sailing", async () => {
    const { db, seat } = await aboardSeat();
    await mark(db, seat, "boarded", 90);
    const atDoor = (hoursSinceStart: number) => {
      const now = nowDate();
      return heldAtTheDoor(db, {
        shopId: seat.shopId,
        tripId: seat.tripId,
        startsAt: new Date(now.getTime() - hoursSinceStart * HOUR),
        now,
        bookingIds: [seat.bookingId],
      });
    };
    await sail(db, seat.tripId, 0.5);
    expect(await atDoor(0.5)).toEqual(new Map([[seat.bookingId, "on_the_water"]]));
    expect(await atDoor(-1)).toEqual(new Map());
    expect(await atDoor(2)).toEqual(new Map());
  });

  it("holds a seat whose dock tap was undone: cleared is silence, not ashore", async () => {
    const { db, open, seat } = await aboardSeat();
    await sail(db, open.id);
    await mark(db, seat, "boarded", 90);
    await mark(db, seat, "cleared", 80);

    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toEqual({
      ok: false,
      reason: "aboard_at_sea",
      hold: "uncounted",
    });
    await untouched(db, seat.bookingId);

    // The dock's own "not boarded" after the undo lets it go.
    await mark(db, seat, "not_boarded", 5, "departure", true);
    expect(await cancelBooking(db, seat.shopId, seat.bookingId)).toMatchObject({ ok: true });
  });

  it("lets go a staffer's seat the crew list marked ashore at the dock", async () => {
    const { db, open } = await seededContext();
    await sail(db, open.id);
    const crew = await crewSeat(db, ctx.shop.id, open.id);
    await markCrew(
      db,
      { shopId: ctx.shop.id, tripId: open.id, personId: crew.personId },
      "not_boarded",
      90,
    );

    expect(await cancelBooking(db, ctx.shop.id, crew.bookingId)).toMatchObject({ ok: true });
  });

  it("holds a staffer's seat when the crew list's ashore tap was undone, or they are off the crew", async () => {
    const { db, open } = await seededContext();
    await sail(db, open.id);
    const undone = await crewSeat(db, ctx.shop.id, open.id);
    const crewOf = { shopId: ctx.shop.id, tripId: open.id, personId: undone.personId };
    await markCrew(db, crewOf, "not_boarded", 90);
    await markCrew(db, crewOf, "cleared", 80);
    expect(await cancelBooking(db, ctx.shop.id, undone.bookingId)).toMatchObject({
      ok: false,
      hold: "uncounted",
    });

    // Taken off the crew: their crew-list word no longer speaks for the seat.
    await markCrew(db, crewOf, "not_boarded", 70);
    await db
      .delete(tripAssignments)
      .where(
        and(eq(tripAssignments.tripId, open.id), eq(tripAssignments.personId, undone.personId)),
      );
    expect(await cancelBooking(db, ctx.shop.id, undone.bookingId)).toMatchObject({
      ok: false,
      hold: "uncounted",
    });
  });

  it("holds a staffer's seat the crew list counted aboard, as on the water", async () => {
    const { db, open } = await seededContext();
    await sail(db, open.id);
    const crew = await crewSeat(db, ctx.shop.id, open.id);
    await markCrew(
      db,
      { shopId: ctx.shop.id, tripId: open.id, personId: crew.personId },
      "boarded",
      90,
    );

    expect(await cancelBooking(db, ctx.shop.id, crew.bookingId)).toMatchObject({
      ok: false,
      hold: "on_the_water",
    });
  });

  it("the diver table's dock word wins over the crew list's ashore", async () => {
    const { db, open } = await seededContext();
    await sail(db, open.id);
    const crew = await crewSeat(db, ctx.shop.id, open.id);
    await markCrew(
      db,
      { shopId: ctx.shop.id, tripId: open.id, personId: crew.personId },
      "not_boarded",
      90,
    );
    await mark(
      db,
      { shopId: ctx.shop.id, tripId: open.id, bookingId: crew.bookingId },
      "boarded",
      80,
    );

    expect(await cancelBooking(db, ctx.shop.id, crew.bookingId)).toMatchObject({
      ok: false,
      hold: "on_the_water",
    });
  });
});

describe("departuresMayBeAtSea", () => {
  it("answers each departure exactly as departureMayBeAtSea does, in one pass", async () => {
    const { db, shop } = await seededContext();
    const now = nowDate();
    const rows = await db
      .select({ id: tripsWithDeleted.id, startsAt: tripsWithDeleted.startsAt })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id));
    const departures = rows.map((row) => ({ tripId: row.id, startsAt: row.startsAt }));
    expect(departures.length).toBeGreaterThan(1);
    const batch = await departuresMayBeAtSea(db, { shopId: shop.id, departures, now });
    for (const { tripId, startsAt } of departures) {
      const single = await departureMayBeAtSea(db, { shopId: shop.id, tripId, startsAt, now });
      expect(batch.has(tripId), tripId).toBe(single);
    }
  });

  it("reads the roll call of a departure whose time has come, as the single read does", async () => {
    const { db, shop, open } = await seededContext();
    const now = nowDate();
    const departed = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: departed, endsAt: new Date(departed.getTime() + 4 * 60 * 60 * 1000) })
      .where(eq(tripsWithDeleted.id, open.id));
    const single = await departureMayBeAtSea(db, {
      shopId: shop.id,
      tripId: open.id,
      startsAt: departed,
      now,
    });
    const batch = await departuresMayBeAtSea(db, {
      shopId: shop.id,
      departures: [{ tripId: open.id, startsAt: departed }],
      now,
    });
    expect(batch.has(open.id)).toBe(single);
  });

  it("is empty for no departures", async () => {
    const { db, shop } = await seededContext();
    expect(
      await departuresMayBeAtSea(db, { shopId: shop.id, departures: [], now: nowDate() }),
    ).toEqual(new Set());
  });
});

describe("a boat nobody can say is empty", () => {
  const boat = { shopId: "", tripId: "", seat: "", mate: "", deckhand: "" };
  const startsAt = () => new Date(nowMs() - 2 * 3_600_000);

  beforeEach(async () => {
    const { db, shop } = ctx;
    const trip = await insertTrip(db, shop.id, { startsAt: startsAt() });
    const diver = await insertPerson(db, shop.id);
    const crew = async (fullName: string) => {
      const person = await insertStaff(db, shop.id, ["crew"], { fullName });
      await ensureTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: person.id });
      return person.id;
    };
    const booked = await insertBooking(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: diver.id,
    });
    Object.assign(boat, {
      shopId: shop.id,
      tripId: trip.id,
      seat: booked.id,
      mate: await crew("Mate"),
      deckhand: await crew("Deckhand"),
    } satisfies typeof boat);
  });

  const mark = (
    who: Partial<SeedRollCallEvidenceInput>,
    status: "boarded" | "not_boarded" | "cleared",
    over: Partial<SeedRollCallEvidenceInput> = {},
  ) =>
    seedRollCallEvidence(
      ctx.db,
      {
        shopId: boat.shopId,
        tripId: boat.tripId,
        recordedByPersonId: boat.mate,
        status,
        occurredAt: nowDate(),
        ...who,
        ...over,
      },
      { observesPrevious: true },
    );
  const seat = () => ({ bookingId: boat.seat });
  const crew = (crewPersonId: string) => ({ subjectKind: "crew" as const, crewPersonId });
  const atSea = async () => {
    const ask = { shopId: boat.shopId, tripId: boat.tripId, startsAt: startsAt(), now: nowDate() };
    const one = await departureMayBeAtSea(ctx.db, ask);
    const many = await departuresMayBeAtSea(ctx.db, {
      shopId: boat.shopId,
      now: nowDate(),
      departures: [ask],
    });
    expect([...many]).toEqual(one ? [boat.tripId] : []);
    return one;
  };

  it("is at sea until every seat and every crew member is marked ashore", async () => {
    expect(await atSea()).toBe(true);
    await mark(seat(), "not_boarded");
    await mark(crew(boat.mate), "not_boarded");
    expect(await atSea()).toBe(true);
    await mark(crew(boat.deckhand), "not_boarded");
    expect(await atSea()).toBe(false);
  });

  it("is not at sea while it is still tied up, though the dock has counted its crew", async () => {
    await mark(crew(boat.mate), "boarded");
    const soon = new Date(nowMs() + 3_600_000);
    await ctx.db
      .update(tripsWithDeleted)
      .set({ startsAt: soon })
      .where(eq(tripsWithDeleted.id, boat.tripId));
    const ask = { shopId: boat.shopId, tripId: boat.tripId, startsAt: soon, now: nowDate() };
    expect(await departureMayBeAtSea(ctx.db, ask)).toBe(false);
  });

  it("is not at sea with no crew and every seat marked ashore", async () => {
    await mark(seat(), "not_boarded");
    await ctx.db.delete(tripAssignments).where(eq(tripAssignments.tripId, boat.tripId));
    expect(await atSea()).toBe(false);
  });

  it("goes by each crew member's newest word", async () => {
    await mark(seat(), "not_boarded");
    await mark(crew(boat.deckhand), "not_boarded");
    await mark(crew(boat.mate), "boarded");
    await mark(crew(boat.mate), "not_boarded");
    expect(await atSea()).toBe(false);
    await mark(crew(boat.mate), "cleared");
    expect(await atSea()).toBe(true);
  });

  it("hears nothing from somebody who was taken off the crew", async () => {
    await mark(seat(), "not_boarded");
    await mark(crew(boat.deckhand), "not_boarded");
    await mark(crew(boat.mate), "boarded");
    await ctx.db.delete(tripAssignments).where(eq(tripAssignments.personId, boat.mate));
    expect(await atSea()).toBe(false);
  });

  it("does not take yesterday's word for today", async () => {
    const days = [startsAt().getTime() - 24 * 3_600_000, startsAt().getTime()];
    await ctx.db.insert(tripScheduleDays).values(
      days.map((at, index) => ({
        shopId: boat.shopId,
        tripId: boat.tripId,
        dayNumber: index + 1,
        startsAt: new Date(at),
        endsAt: new Date(at + 4 * 3_600_000),
      })),
    );
    await mark(seat(), "not_boarded", { meetingDay: 1 });
    await mark(crew(boat.deckhand), "not_boarded", { meetingDay: 1 });
    await mark(crew(boat.mate), "not_boarded", { meetingDay: 0 });
    expect(await atSea()).toBe(true);
    await mark(crew(boat.mate), "not_boarded", { meetingDay: 1 });
    expect(await atSea()).toBe(false);
  });

  it("holds a diver whose only count was made for another meeting as uncertain", async () => {
    await mark(seat(), "boarded", { source: "offline", offlineMeetingGeneration: 41 });
    expect(
      await aboardAtSeaBookingIds(ctx.db, {
        shopId: boat.shopId,
        tripId: boat.tripId,
        now: nowDate(),
      }),
    ).toEqual(new Map([[boat.seat, "uncertain"]]));
  });
});
