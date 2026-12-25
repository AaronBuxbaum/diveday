import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { associateDateRequestOfferBooking } from "@/db/bookings/interests";
import { cards, interests } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertInterest, insertTrip } from "@/test/rows";
import { cancelBooking } from "./cancel";
import { createBooking } from "./create";

const ctx = fileScopedShopContext();

async function canceledSeat() {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const book = async (extra: Partial<Parameters<typeof createBooking>[1]> = {}) =>
    createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: trip.id,
      fullName: "Sol Marin",
      email: "sol-marin@example.com",
      ...extra,
    });
  const seat = await book();
  if (!seat.ok) throw new Error(`setup seat failed: ${seat.reason}`);
  return { db, shop, trip, seat, book };
}

async function offeredRequest(tripId: string, name: string) {
  const { db, shop } = ctx;
  const request = await insertInterest(db, {
    shopId: shop.id,
    scope: "date",
    interest: "reef dive",
    name,
    email: `${name.toLowerCase().replaceAll(" ", "-")}@example.com`,
  });
  const offer = await insertInterest(db, {
    shopId: shop.id,
    scope: "departure",
    tripId,
    parentInterestId: request.id,
    partySize: 1,
    offeredAt: nowDate(),
  });
  return { request, offer };
}

it("keeps the card a new diver said they hold", async () => {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Ines Vidal",
    email: "ines-vidal@example.com",
    declared: { level: "open_water", agency: "padi", identifier: "OW-2" },
  });
  if (!seat.ok) throw new Error(`seat failed: ${seat.reason}`);
  expect(
    await db.select({ level: cards.level }).from(cards).where(eq(cards.personId, seat.personId)),
  ).toEqual([{ level: "open_water" }]);
});

describe("a seat booked again after a cancel", () => {
  it("keeps the card the diver said they hold", async () => {
    const { db, shop, seat, book } = await canceledSeat();
    const held = () =>
      db
        .select({ level: cards.level })
        .from(cards)
        .where(and(eq(cards.shopId, shop.id), eq(cards.personId, seat.personId)));
    expect(await held()).toEqual([]);
    await cancelBooking(db, shop.id, seat.bookingId);
    expect(
      await book({ declared: { level: "open_water", agency: "padi", identifier: "OW-1" } }),
    ).toMatchObject({ ok: true, bookingId: seat.bookingId });
    expect(await held()).toEqual([{ level: "open_water" }]);
  });

  it("is refused once the offer it was booked under is gone, and taken while it stands", async () => {
    const { db, shop, trip, seat, book } = await canceledSeat();
    const { request, offer } = await offeredRequest(trip.id, "Sol Marin");
    expect(
      await associateDateRequestOfferBooking(db, {
        shopId: shop.id,
        tripId: trip.id,
        requestId: request.id,
        bookingId: seat.bookingId,
      }),
    ).toBe(true);
    await cancelBooking(db, shop.id, seat.bookingId);
    await db.update(interests).set({ offeredAt: null }).where(eq(interests.id, offer.id));
    expect(await book()).toEqual({ ok: false, reason: "date_request_offer_unavailable" });
    await db.update(interests).set({ offeredAt: nowDate() }).where(eq(interests.id, offer.id));
    expect(await book()).toMatchObject({ ok: true, bookingId: seat.bookingId });
  });

  it("is refused when it is booked again for another request's offer", async () => {
    const { db, shop, trip, seat, book } = await canceledSeat();
    const own = await offeredRequest(trip.id, "Sol Marin");
    const other = await offeredRequest(trip.id, "Noor Haddad");
    expect(
      await associateDateRequestOfferBooking(db, {
        shopId: shop.id,
        tripId: trip.id,
        requestId: own.request.id,
        bookingId: seat.bookingId,
      }),
    ).toBe(true);
    await cancelBooking(db, shop.id, seat.bookingId);
    expect(await book({ dateRequestInterestId: other.request.id })).toEqual({
      ok: false,
      reason: "date_request_departure_conflict",
    });
  });
});
