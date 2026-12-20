import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  paymentOperationIntents,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { unseededTestDb } from "@/test/db";
import { recordCheckoutCollection } from "../collection-ledger";
import { getBookingPayment, setBookingPaymentIfNotFinal } from "../payments";
import { recordStripeChargeRefund } from "./external";

async function partyWithCancelledCompanion() {
  const db = await unseededTestDb();
  const [shop] = await db
    .insert(shops)
    .values({ name: "Dash Shop", slug: "dash-shop", timezone: "UTC" })
    .returning();
  if (!shop) throw new Error("shop missing");
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Reef",
      startsAt: new Date("2031-09-01T12:00:00Z"),
      endsAt: new Date("2031-09-01T15:00:00Z"),
      capacity: 8,
      priceCents: 10_000,
    })
    .returning();
  if (!trip) throw new Error("trip missing");
  const seat = async (fullName: string) => {
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName })
      .returning();
    if (!person) throw new Error("person missing");
    const [booking] = await db
      .insert(bookings)
      .values({ shopId: shop.id, tripId: trip.id, personId: person.id, bookedAs: "diver" })
      .returning();
    if (!booking) throw new Error("booking missing");
    return booking;
  };
  const boarding = await seat("Pat Party");
  const companion = await seat("Sam Second");
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: shop.id,
      tripId: trip.id,
      currency: "usd",
      amountPerDiverCents: 10_000,
      totalCents: 20_000,
      settledTotalCents: 20_000,
      taxCents: 0,
      status: "completed",
      stripeAccountId: "acct_dash",
      stripeSessionId: "cs_dash",
      stripePaymentIntentId: "pi_dash",
      completedAt: new Date("2026-07-21T13:30:00Z"),
    })
    .returning();
  if (!checkout) throw new Error("checkout missing");
  for (const booking of [boarding, companion])
    await db.insert(checkoutBookingsOfEitherPurpose).values({
      shopId: shop.id,
      checkoutId: checkout.id,
      bookingId: booking.id,
      tripCents: 10_000,
    });
  await db.transaction((tx) => recordCheckoutCollection(tx, shop.id, checkout.id));
  await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, companion.id));
  for (const booking of [boarding, companion])
    await db.transaction((tx) =>
      setBookingPaymentIfNotFinal(tx, {
        shopId: shop.id,
        bookingId: booking.id,
        status: "paid",
        amountCents: 10_000,
        currency: "usd",
        provider: "stripe",
        providerRef: "cs_dash",
        operation: "checkout_settled",
        receiptSource: { checkoutId: checkout.id },
      }),
    );
  const refund = (amountRefundedCents: number) =>
    recordStripeChargeRefund(db, {
      stripeAccountId: "acct_dash",
      paymentIntentId: "pi_dash",
      chargeId: "ch_dash",
      amountRefundedCents,
      occurredAt: new Date("2026-07-21T15:00:00Z"),
    });
  const companionHold = async () =>
    (
      await db
        .select({ status: paymentOperationIntents.status })
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.bookingId, companion.id))
    ).map((row) => row.status);
  const parked = async () =>
    (
      await db
        .select({
          errorMessage: paymentOperationIntents.errorMessage,
          amountCents: paymentOperationIntents.amountCents,
        })
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.stripeObjectId, "ch_dash"))
    ).map((row) => ({ errorMessage: row.errorMessage, amountCents: row.amountCents }));
  return { db, shop, boarding, refund, companionHold, parked };
}

describe("a dashboard refund on a party checkout whose companion was canceled before it paid", () => {
  it("of exactly the held share leaves the boarding diver paid and clears the companion's hold", async () => {
    const f = await partyWithCancelledCompanion();
    expect(await f.companionHold()).toEqual(["started"]);
    expect((await getBookingPayment(f.db, f.shop.id, f.boarding.id))?.status).toBe("paid");

    expect(await f.refund(10_000)).toEqual({ status: "checkout_refunded" });

    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject({
      status: "paid",
      amountCents: 10_000,
    });
    expect(await f.companionHold()).toEqual(["succeeded"]);
    expect(await f.parked()).toEqual([]);
  });

  it("of any other amount is parked for the desk to match and reverses no seat", async () => {
    const f = await partyWithCancelledCompanion();

    expect(await f.refund(4_000)).toEqual({ status: "checkout_unattributed" });

    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject({
      status: "paid",
      amountCents: 10_000,
    });
    expect(await f.companionHold()).toEqual(["started"]);
    expect(await f.parked()).toEqual([
      { errorMessage: "unattributed_refund:4000", amountCents: 4_000 },
    ]);
  });

  it("of the whole charge clears the hold and refunds the boarding diver", async () => {
    const f = await partyWithCancelledCompanion();

    expect(await f.refund(20_000)).toEqual({ status: "checkout_refunded" });

    expect(await getBookingPayment(f.db, f.shop.id, f.boarding.id)).toMatchObject({
      status: "refunded",
      amountCents: 0,
    });
    expect(await f.companionHold()).toEqual(["succeeded"]);
  });
});
