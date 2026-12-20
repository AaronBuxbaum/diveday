import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listUnfinished } from "@/db/platform/unfinished";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  paymentOperationIntents,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { staffTranslator } from "@/i18n/staff-messages";
import { paidAfterCancelDetailText } from "@/i18n/today-office-labels";
import { unseededTestDb } from "@/test/db";
import { recordCheckoutCollection } from "../collection-ledger";
import { getBookingPayment, setBookingPaymentIfNotFinal } from "../payments";
import { recordStripeChargeRefund } from "./external";

async function partyWithCancelledCompanions(cancelled = 1) {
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
  const companions: Awaited<ReturnType<typeof seat>>[] = [];
  for (let n = 0; n < cancelled; n++) companions.push(await seat(`Sam Second ${n}`));
  const seats = [boarding, ...companions];
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: shop.id,
      tripId: trip.id,
      currency: "usd",
      amountPerDiverCents: 10_000,
      totalCents: 10_000 * seats.length,
      settledTotalCents: 10_000 * seats.length,
      taxCents: 0,
      status: "completed",
      stripeAccountId: "acct_dash",
      stripeSessionId: "cs_dash",
      stripePaymentIntentId: "pi_dash",
      completedAt: new Date("2026-07-21T13:30:00Z"),
    })
    .returning();
  if (!checkout) throw new Error("checkout missing");
  for (const booking of seats)
    await db.insert(checkoutBookingsOfEitherPurpose).values({
      shopId: shop.id,
      checkoutId: checkout.id,
      bookingId: booking.id,
      tripCents: 10_000,
    });
  await db.transaction((tx) => recordCheckoutCollection(tx, shop.id, checkout.id));
  await db
    .update(bookings)
    .set({ status: "cancelled" })
    .where(
      inArray(
        bookings.id,
        companions.map((companion) => companion.id),
      ),
    );
  for (const booking of seats)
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
    db
      .select({
        status: paymentOperationIntents.status,
        amountCents: paymentOperationIntents.amountCents,
      })
      .from(paymentOperationIntents)
      .where(
        inArray(
          paymentOperationIntents.bookingId,
          companions.map((companion) => companion.id),
        ),
      );
  const heldOnToday = async () =>
    (await listUnfinished(db, shop.id, "payment_operation", { olderThan: null })).map(
      (row) => row.paidAfterCancel?.amountCents,
    );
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
  return { db, shop, boarding, refund, companionHold, heldOnToday, parked };
}

describe("the desk's line after a dashboard refund drew down a canceled seat's hold", () => {
  it("tells the desk what is still held, not that only the remainder arrived", async () => {
    const f = await partyWithCancelledCompanions();
    expect(await f.refund(8_000)).toEqual({ status: "checkout_refunded" });
    const [held] = await f.heldOnToday();
    expect(held).toBe(2_000);
    const line = paidAfterCancelDetailText(staffTranslator("en-US"), {
      amount: "$20.00",
      when: "Jul 21",
    });
    expect(line).toMatch(/^\$20\.00 is held for a canceled seat/);
  });
});
