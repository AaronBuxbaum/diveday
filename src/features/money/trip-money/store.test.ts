import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { type OrderStatus, orderLineItems, orders } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { anOrder } from "@/test/diver-money";
import { text } from "@/test/narrow";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { setBookingPayment } from "@/test/seat-payment";
import { getTripMoney } from "./store";

const OTHER_SHOP_ID = "00000000-0000-0000-0000-000000000000";
const ctx = fileScopedShopContext();

/**
 * **The Money card reads what is recorded** (layer E): a hand-marked payment
 * is collected at what the shop holds, the seat's unpaid rest is owed, and
 * another shop reads none of it.
 */
describe("a departure's money, from its records", () => {
  it("collects a recorded payment and owes the rest of a priced seat", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const trip = trips.find(
      (row) => !row.course && row.capacity - row.booked >= 1 && (row.priceCents ?? 0) > 0,
    );
    if (!trip) throw new Error("no priced demo departure with room");
    const before = await getTripMoney(db, shop, trip.id);
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Money Diver",
        email: "money-diver@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const bookingId = text(party.bookings[0]?.bookingId);
    const deposit = 1_000;
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "deposit_paid",
      amountCents: deposit,
      currency: shop.currency,
      method: "cash",
    });
    const after = await getTripMoney(db, shop, trip.id);
    expect(after.collectedCents - before.collectedCents).toBe(deposit);
    expect(after.owedCents - before.owedCents).toBeGreaterThan(0);
    expect(after.currency).toBe(shop.currency);
    const other = await getTripMoney(db, { id: OTHER_SHOP_ID, currency: shop.currency }, trip.id);
    expect(other).toMatchObject({ collectedCents: 0, owedCents: 0, rentalCents: 0 });
  });
});

describe("the rental line of an invoice on a seat", () => {
  async function rentalOnInvoice(status: OrderStatus) {
    const { db, shop } = ctx;
    const person = await insertPerson(db, shop.id, { fullName: "Rental Renata" });
    const trip = await insertTrip(db, shop.id, { title: "Rental Reef", capacity: 8 });
    const booking = await insertBooking(
      db,
      { shopId: shop.id, tripId: trip.id, personId: person.id },
      { status: "booked" },
    );
    const orderId = randomUUID();
    await db.insert(orders).values(
      anOrder({
        id: orderId,
        shopId: shop.id,
        bookingId: booking.id,
        personId: person.id,
        createdByPersonId: person.id,
        status,
        currency: shop.currency,
        totalCents: 13_970,
        stripeInvoiceId: `in_${orderId}`,
        stripePaymentIntentId: `pi_${orderId}`,
      }),
    );
    await db.insert(orderLineItems).values(
      [
        { kind: "trip_fee" as const, description: "Seat", unitAmountCents: 12_573 },
        { kind: "rental" as const, description: "BCD", unitAmountCents: 1_397 },
      ].map((line) => ({ ...line, shopId: shop.id, orderId, quantity: 1 })),
    );
    const money = await getTripMoney(db, shop, trip.id);
    return { cents: money.rentalCents, guests: money.rentalGuests };
  }

  it.each([
    ["paid", { cents: 1_397, guests: 1 }],
    ["partly_refunded", { cents: 698, guests: 1 }],
    ["refunded", { cents: 0, guests: 0 }],
    ["open", { cents: 0, guests: 0 }],
    ["void", { cents: 0, guests: 0 }],
    ["uncollectible", { cents: 0, guests: 0 }],
  ] as const)("on a %s invoice is what the shop still holds of it", async (status, rental) => {
    expect(await rentalOnInvoice(status)).toEqual(rental);
  });
});
