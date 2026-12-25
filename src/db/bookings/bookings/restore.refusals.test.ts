import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, interests, peopleWithRemoved } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertInterest, insertPerson, insertTrip } from "@/test/rows";
import { cancelBooking } from "./cancel";
import { createBooking } from "./create";
import { restoreBooking } from "./restore";

const ctx = fileScopedShopContext();

async function statusOf(bookingId: string) {
  const [seat] = await ctx.db.select().from(bookings).where(eq(bookings.id, bookingId));
  return seat?.status;
}

describe("restoreBooking on a seat whose diver was merged away", () => {
  it("restores nothing when the kept record never held a seat here", async () => {
    const { db, shop } = ctx;
    const trip = await insertTrip(db, shop.id);
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Maya Rivera",
    });
    if (!seat.ok) throw new Error("setup seat failed");
    await cancelBooking(db, shop.id, seat.bookingId);
    const kept = await insertPerson(db, shop.id, { fullName: "Maya Rivera" });
    await db
      .update(peopleWithRemoved)
      .set({
        mergedIntoPersonId: kept.id,
        mergedByPersonId: kept.id,
        mergedAt: nowDate(),
        deletedAt: nowDate(),
      })
      .where(eq(peopleWithRemoved.id, seat.personId));

    expect(await restoreBooking(db, shop.id, seat.bookingId)).toBe("not_found");
    expect(await statusOf(seat.bookingId)).toBe("cancelled");
  });
});

describe("restoreBooking on a seat booked for a date request", () => {
  async function requestedSeat() {
    const { db, shop } = ctx;
    const trip = await insertTrip(db, shop.id);
    const request = await insertInterest(db, {
      shopId: shop.id,
      scope: "date",
      askedBy: "diver",
      interest: "reef dive",
      name: "Ida Request",
      email: "ida-request@example.com",
    });
    const offer = await insertInterest(db, {
      shopId: shop.id,
      scope: "departure",
      askedBy: "diver",
      tripId: trip.id,
      parentInterestId: request.id,
      partySize: 2,
      offeredAt: nowDate(),
    });
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Ida Request",
      dateRequestInterestId: request.id,
    });
    if (!seat.ok) throw new Error(`setup seat failed: ${seat.reason}`);
    await cancelBooking(db, shop.id, seat.bookingId);
    return { db, shop, trip, request, offer, seat };
  }

  it("puts the diver back while their request still has room for them", async () => {
    const { db, shop, seat } = await requestedSeat();
    expect(await restoreBooking(db, shop.id, seat.bookingId)).toBe("restored");
    expect(await statusOf(seat.bookingId)).toBe("booked");
  });

  it("refuses once others took both of the request's seats", async () => {
    const { db, shop, trip, request, seat } = await requestedSeat();
    for (const fullName of ["Otto Instead", "Uma Instead"]) {
      const other = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName,
        dateRequestInterestId: request.id,
      });
      expect(other).toMatchObject({ ok: true });
    }
    expect(await restoreBooking(db, shop.id, seat.bookingId)).toBe("date_request_party_full");
    expect(await statusOf(seat.bookingId)).toBe("cancelled");
  });

  it("refuses once the offer that seated them is withdrawn", async () => {
    const { db, shop, offer, seat } = await requestedSeat();
    await db.update(interests).set({ offeredAt: null }).where(eq(interests.id, offer.id));
    expect(await restoreBooking(db, shop.id, seat.bookingId)).toBe(
      "date_request_offer_unavailable",
    );
    expect(await statusOf(seat.bookingId)).toBe("cancelled");
  });
});
