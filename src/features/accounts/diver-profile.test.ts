// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, peopleWithRemoved } from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { openOwnTrip, readDiverProfile } from "./diver-profile";

/**
 * **A signed-in diver's own trip, from My profile** (diver-public-02): the row
 * opens that seat's trip-prep page, or the recap for a day already dived,
 * never the sales page of a trip they already hold. Only the session's own
 * seats open anything.
 */

const ctx = fileScopedShopContext();

async function seat(db: AppDb, shopId: string, hoursFromNow: number, email: string) {
  const now = nowDate();
  const at = (hours: number) => new Date(now.getTime() + hours * 60 * 60 * 1000);
  const trip = await createTrip(db, {
    shopId,
    title: "Two-Tank Reef",
    startsAt: at(hoursFromNow),
    endsAt: at(hoursFromNow + 4),
    capacity: 6,
    plannedDives: 2,
  });
  if (!trip) throw new Error("trip not created");
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId, fullName: "Nora Quinn", email })
    .returning();
  if (!person) throw new Error("person not created");
  const [booking] = await db
    .insert(bookings)
    .values({ shopId, tripId: trip.id, personId: person.id, bookedAs: "diver" })
    .returning();
  if (!booking) throw new Error("booking not created");
  return { personId: person.id, bookingId: booking.id };
}

describe("openOwnTrip", () => {
  it("opens an upcoming seat's own trip-prep page", async () => {
    const { db, shop } = ctx;
    const own = await seat(db, shop.id, 48, "nora.upcoming@example.com");
    const path = await openOwnTrip(db, { shopId: shop.id, ...own });
    expect(path).toMatch(/^\/ready\/[^/]+$/);
  });

  it("opens a past day's recap", async () => {
    const { db, shop } = ctx;
    const own = await seat(db, shop.id, -24 * 7, "nora.past@example.com");
    const path = await openOwnTrip(db, { shopId: shop.id, ...own });
    expect(path).toMatch(/^\/recap\/[^/]+$/);
  });

  it("opens nothing for somebody else's seat", async () => {
    const { db, shop } = ctx;
    const mine = await seat(db, shop.id, 48, "nora.mine@example.com");
    const theirs = await seat(db, shop.id, 48, "other.diver@example.com");
    expect(
      await openOwnTrip(db, {
        shopId: shop.id,
        personId: mine.personId,
        bookingId: theirs.bookingId,
      }),
    ).toBeNull();
  });
});

describe("readDiverProfile", () => {
  it("lists a held seat in neither upcoming nor past", async () => {
    const { db, shop } = ctx;
    const own = await seat(db, shop.id, 48, "nora.held@example.com");
    const now = nowDate();
    const at = (hours: number) => new Date(now.getTime() + hours * 60 * 60 * 1000);
    const held = async (hoursFromNow: number) => {
      const trip = await createTrip(db, {
        shopId: shop.id,
        title: "Held Seat Dive",
        startsAt: at(hoursFromNow),
        endsAt: at(hoursFromNow + 4),
        capacity: 6,
        plannedDives: 2,
      });
      if (!trip) throw new Error("trip not created");
      await db.insert(bookings).values({
        shopId: shop.id,
        tripId: trip.id,
        personId: own.personId,
        bookedAs: "diver",
        identityUnconfirmedAt: now,
        identityBookedAs: "Tom Quinn",
      });
    };
    await held(72);
    await held(-24 * 7);

    const profile = await readDiverProfile(db, {
      shopId: shop.id,
      personId: own.personId,
      currency: "USD",
    });
    expect(profile?.upcoming.map((row) => row.bookingId)).toEqual([own.bookingId]);
    expect(profile?.past).toEqual([]);
  });
});
