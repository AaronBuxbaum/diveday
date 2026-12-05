import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { bookings as bookingsTable } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  boardAtDeparture,
  HOUR,
  returnedTrip,
} from "@/test/substrate-fixtures/db/roll-call-test-fixtures";
import { listUnaccountedForByTrip } from "./manifests";

// One seeded database for the file and a rolled-back transaction per test.
const ctx = fileScopedShopContext();

/**
 * **Who the crew have not counted back aboard** (issue #2404): the seats that
 * keep a departure from reading as finished. A safety read, so the cases are
 * the ones that could hide a diver (a later count, a retraction, a correction,
 * the dock) and the ones that could invent one (a cleared mis-tap, a
 * cancelled seat, another boat).
 */

async function boat(divers = 3, plannedDives = 2) {
  const { db, shop } = ctx;
  const made = await returnedTrip(db, shop.id, { endedHoursAgo: 1, divers, plannedDives });
  await boardAtDeparture(db, {
    shopId: shop.id,
    tripId: made.trip.id,
    staffId: made.staffId,
    bookingIds: made.bookingIds,
  });
  let minute = 0;
  /** Audit instants are spaced; observation is explicitly opted into by the author. */
  const say = async (
    bookingId: string,
    checkpoint: "departure" | "after_dive_1" | "after_dive_2" | (string & {}),
    status: "boarded" | "not_boarded" | "cleared",
    tripId = made.trip.id,
    observesPrevious = false,
  ) => {
    minute += 1;
    await seedRollCallEvidence(
      db,
      {
        shopId: shop.id,
        tripId,
        bookingId,
        recordedByPersonId: made.staffId,
        status,
        checkpoint,
        source: "live",
        occurredAt: new Date(nowMs() - HOUR + minute * 60_000),
      },
      { observesPrevious },
    );
  };
  const unaccounted = async () =>
    [...((await listUnaccountedForByTrip(db, shop.id, [made.trip.id])).get(made.trip.id) ?? [])]
      .sort()
      .map((id) => made.bookingIds.indexOf(id));
  return { ...made, say, unaccounted };
}

describe("listUnaccountedForByTrip", () => {
  it("holds a seat recorded not back aboard at an after-dive checkpoint", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_1", "not_boarded");
    await say(bookingIds[1] as string, "after_dive_1", "boarded");
    expect(await unaccounted()).toEqual([0]);
  });

  it("keeps holding it when nobody has spoken for the seat at the next checkpoint", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_1", "not_boarded");
    // The rest of the boat is counted at dive 2; the missing diver is not named, so is not back.
    await say(bookingIds[1] as string, "after_dive_2", "boarded");
    expect(await unaccounted()).toEqual([0]);
  });

  it("lets a later count aboard clear it, and only a later one", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_1", "not_boarded");
    await say(bookingIds[0] as string, "after_dive_2", "boarded");
    expect(await unaccounted()).toEqual([]);
    // Missing at the later count, counted at the earlier one: the latest word is missing.
    await say(bookingIds[1] as string, "after_dive_1", "boarded");
    await say(bookingIds[1] as string, "after_dive_2", "not_boarded");
    expect(await unaccounted()).toEqual([1]);
  });

  it("is cleared by an observed correction at the same checkpoint", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_1", "not_boarded");
    await say(bookingIds[0] as string, "after_dive_1", "boarded", undefined, true);
    expect(await unaccounted()).toEqual([]);
    // And the other way round: a diver counted aboard then found not to be is missing.
    await say(bookingIds[1] as string, "after_dive_1", "boarded");
    await say(bookingIds[1] as string, "after_dive_1", "not_boarded", undefined, true);
    expect(await unaccounted()).toEqual([1]);
  });

  it("is cleared by a retraction of a mis-tapped not-back, and not by the retraction of an older word", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_1", "not_boarded");
    await say(bookingIds[0] as string, "after_dive_1", "cleared", undefined, true);
    expect(await unaccounted()).toEqual([]);
    // A retraction at dive 2 drops dive 2 out; the dive 1 word still stands.
    await say(bookingIds[1] as string, "after_dive_1", "not_boarded");
    await say(bookingIds[1] as string, "after_dive_2", "boarded");
    await say(bookingIds[1] as string, "after_dive_2", "cleared", undefined, true);
    expect(await unaccounted()).toEqual([1]);
  });

  it("retains an unobserved opposing report instead of treating its later audit clock as correction", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_1", "not_boarded");
    await say(bookingIds[0] as string, "after_dive_1", "boarded");
    expect(await unaccounted()).toEqual([0]);
  });

  it("reads two spellings of one checkpoint as one, newest word standing", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_02", "boarded");
    await say(bookingIds[0] as string, "after_dive_2", "not_boarded");
    expect(await unaccounted()).toEqual([0]);
  });

  it("reads no checkpoint without a place in the day", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "after_dive_0", "not_boarded");
    await say(bookingIds[1] as string, "after_dive_1.5", "not_boarded");
    await say(bookingIds[2] as string, "pickup", "not_boarded");
    expect(await unaccounted()).toEqual([]);
  });

  it("never reads the dock: a diver who never left is not missing", async () => {
    const { bookingIds, say, unaccounted } = await boat();
    await say(bookingIds[0] as string, "departure", "not_boarded");
    expect(await unaccounted()).toEqual([]);
  });

  it("leaves out a cancelled seat, and another boat's", async () => {
    const { db, shop } = ctx;
    const { trip, bookingIds, staffId, say, unaccounted } = await boat();
    const other = await returnedTrip(db, shop.id, {
      endedHoursAgo: 1,
      divers: 1,
      plannedDives: 1,
      title: "Another boat",
    });
    await say(bookingIds[0] as string, "after_dive_1", "not_boarded");
    await say(bookingIds[1] as string, "after_dive_1", "not_boarded");
    await say(other.bookingIds[0] as string, "after_dive_1", "not_boarded", other.trip.id);
    await db
      .update(bookingsTable)
      .set({ status: "cancelled" })
      .where(and(eq(bookingsTable.id, bookingIds[1] as string)));
    expect(await unaccounted()).toEqual([0]);

    const both = await listUnaccountedForByTrip(db, shop.id, [trip.id, other.trip.id]);
    expect([...(both.get(other.trip.id) ?? [])]).toEqual([other.bookingIds[0]]);
    // Another shop's trips are never read through this shop's id.
    expect((await listUnaccountedForByTrip(db, staffId, [trip.id])).size).toBe(0);
    void cancelBooking;
  });

  it("answers nothing for no trips without a read", async () => {
    expect((await listUnaccountedForByTrip(ctx.db, ctx.shop.id, [])).size).toBe(0);
  });
});
