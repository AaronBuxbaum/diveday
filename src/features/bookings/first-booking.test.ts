// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  bookings,
  peopleWithRemoved,
  priorVisits,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { shopFirstBooking } from "./first-booking";

const ctx = fileScopedShopContext();

/** Nothing is stored: the reader is the whole rule (ADR 20260827-first-light). */
const NOW = new Date("2026-09-01T14:00:00.000Z");

async function freshShop(slug: string, { fresh = false } = {}) {
  const db = fresh ? (await seededShopContext()).db : ctx.db;
  const [shop] = await db
    .insert(shops)
    .values({ name: `Shop ${slug}`, slug, timezone: "America/New_York" })
    .returning();
  if (!shop) throw new Error("test shop insert failed");
  return { db, shopId: shop.id };
}

async function aDeparture(db: AppDb, shopId: string, startsAt: Date, title = "Two-Tank Reef") {
  const trip = await createTrip(db, {
    shopId,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("test trip insert failed");
  return trip;
}

async function aSeat(
  db: AppDb,
  shopId: string,
  tripId: string,
  fullName: string,
  status: "booked" | "cancelled" | "no_show" = "booked",
) {
  const [person] = await db.insert(peopleWithRemoved).values({ shopId, fullName }).returning();
  if (!person) throw new Error("test person insert failed");
  const [booking] = await db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId, tripId, personId: person.id, status })
    .returning();
  if (!booking) throw new Error("test booking insert failed");
  return booking;
}

describe("shopFirstBooking", () => {
  it("says nothing for a shop nobody has booked", async () => {
    const { db, shopId } = await freshShop("first-booking-none");
    await aDeparture(db, shopId, new Date("2026-09-05T12:30:00.000Z"));
    expect(await shopFirstBooking(db, shopId, NOW)).toBeNull();
  });

  it("names the diver and the departure on the shop's very first seat", async () => {
    const { db, shopId } = await freshShop("first-booking-one");
    const trip = await aDeparture(
      db,
      shopId,
      new Date("2026-09-05T12:30:00.000Z"),
      "Two-Tank — Alligator Reef",
    );
    await aSeat(db, shopId, trip.id, "Ravi Chandra");

    const mark = await shopFirstBooking(db, shopId, NOW);
    expect(mark).toMatchObject({
      tripId: trip.id,
      tripTitle: "Two-Tank — Alligator Reef",
      diverName: "Ravi Chandra",
      priceCents: null,
      currency: "usd",
      paymentStatus: null,
      paymentAmountCents: null,
      paymentCurrency: null,
      waiverSigned: false,
    });
  });

  it("ends forever at the second booking, whichever departure it is on", async () => {
    const { db, shopId } = await freshShop("first-booking-two");
    const trip = await aDeparture(db, shopId, new Date("2026-09-05T12:30:00.000Z"));
    await aSeat(db, shopId, trip.id, "Ravi Chandra");
    await aSeat(db, shopId, trip.id, "Noor Rahman");
    expect(await shopFirstBooking(db, shopId, NOW)).toBeNull();
  });

  /** The query has no promised row order, so equal `createdAt` with reversed UUIDs must end it either way. */
  it("ends the moment on a second seat regardless of booking UUIDs", async () => {
    const together = new Date("2026-08-20T15:00:00.000Z");
    const lower = "00000000-0000-4000-8000-000000000001";
    const higher = "00000000-0000-4000-8000-000000000002";

    for (const [first, second] of [
      [lower, higher],
      [higher, lower],
    ]) {
      // Its own database per pass: both passes write the same two booking ids.
      const { db, shopId } = await freshShop(`first-booking-tie-${first.slice(-1)}`, {
        fresh: true,
      });
      const trip = await aDeparture(db, shopId, new Date("2026-09-05T12:30:00.000Z"));
      const one = await aSeat(db, shopId, trip.id, "Ravi Chandra");
      const two = await aSeat(db, shopId, trip.id, "Noor Rahman");
      await db
        .update(bookings)
        .set({ createdAt: together, id: first })
        .where(eq(bookings.id, one.id));
      await db
        .update(bookings)
        .set({ createdAt: together, id: second })
        .where(eq(bookings.id, two.id));

      expect(await shopFirstBooking(db, shopId, NOW)).toBeNull();
    }
  });

  it("counts a canceled booking against the history but never celebrates one", async () => {
    // The count is over every row: a second diver after one cancellation is no first booking.
    const { db, shopId } = await freshShop("first-booking-cancelled");
    const trip = await aDeparture(db, shopId, new Date("2026-09-05T12:30:00.000Z"));
    await aSeat(db, shopId, trip.id, "Ravi Chandra", "cancelled");
    expect(await shopFirstBooking(db, shopId, NOW)).toBeNull();

    await aSeat(db, shopId, trip.id, "Noor Rahman");
    expect(await shopFirstBooking(db, shopId, NOW)).toBeNull();
  });

  /**
   * `noShowGate` opens at the scheduled start and `hasSailed` an hour after, so in that hour the
   * status ends the moment, not the clock.
   */
  it("lets the counter end the moment in the hour the departure is still ahead", async () => {
    const { db, shopId } = await freshShop("first-booking-no-show");
    // Ten minutes past its scheduled time: the no-show door is open and the
    // late-arrival buffer still has fifty minutes to run.
    const trip = await aDeparture(db, shopId, new Date(NOW.getTime() - 10 * 60 * 1000));
    const booking = await aSeat(db, shopId, trip.id, "Ravi Chandra");
    expect(await shopFirstBooking(db, shopId, NOW)).not.toBeNull();

    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, booking.id));
    expect(await shopFirstBooking(db, shopId, NOW)).toBeNull();
  });

  it("holds through the late-arrival buffer, then lets the boat take the moment with it", async () => {
    const { db, shopId } = await freshShop("first-booking-sailed");
    // Fifty minutes ago: inside the one-hour sailed buffer.
    const trip = await aDeparture(db, shopId, new Date(NOW.getTime() - 50 * 60 * 1000));
    await aSeat(db, shopId, trip.id, "Ravi Chandra");
    expect(await shopFirstBooking(db, shopId, NOW)).not.toBeNull();

    const later = new Date(NOW.getTime() + 20 * 60 * 1000);
    expect(await shopFirstBooking(db, shopId, later)).toBeNull();
  });

  it("goes with a departure the shop took off the board", async () => {
    const { db, shopId } = await freshShop("first-booking-deleted-trip");
    const trip = await aDeparture(db, shopId, new Date("2026-09-05T12:30:00.000Z"));
    await aSeat(db, shopId, trip.id, "Ravi Chandra");
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: NOW })
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(await shopFirstBooking(db, shopId, NOW)).toBeNull();
  });

  it("still fires for a shop that imported ten years of history last week", async () => {
    // Imported prior visits live in `prior_visits`, not `bookings`.
    const { db, shopId } = await freshShop("first-booking-imported");
    const trip = await aDeparture(db, shopId, new Date("2026-09-05T12:30:00.000Z"));
    const booking = await aSeat(db, shopId, trip.id, "Ravi Chandra");
    const [imported] = await db
      .insert(peopleWithRemoved)
      .values({ shopId, fullName: "Yara Halabi" })
      .returning();
    if (!imported) throw new Error("test person insert failed");
    await db.insert(priorVisits).values({
      shopId,
      personId: imported.id,
      visitedOn: "2019-06-14",
      title: "Two-tank Molasses Reef",
      dedupeKey: "legacy-1",
      importedAt: NOW,
    });

    const mark = await shopFirstBooking(db, shopId, NOW);
    expect(mark?.bookingId).toBe(booking.id);
  });

  it("is not fooled by another shop's bookings", async () => {
    // The seeded demo shop shares this database and has a boardful.
    const { db, shopId } = await freshShop("first-booking-tenant");
    const trip = await aDeparture(db, shopId, new Date("2026-09-05T12:30:00.000Z"));
    await aSeat(db, shopId, trip.id, "Ravi Chandra");
    expect(await shopFirstBooking(db, shopId, NOW)).not.toBeNull();
  });
});
