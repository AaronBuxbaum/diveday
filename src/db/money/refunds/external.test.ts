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
import { setBookingPayment } from "@/test/seat-payment";
import { recordCheckoutCollection } from "../collection-ledger";
import { getBookingPayment, setBookingPaymentIfNotFinal } from "../payments";
import { recordStripeChargeRefund } from "./external";

async function coverReleasedSeat(
  db: Awaited<ReturnType<typeof unseededTestDb>>,
  at: { shop: { id: string }; trip: { id: string }; checkout: { id: string } },
) {
  const [companion] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: at.shop.id, fullName: "Companion" })
    .returning();
  if (!companion) throw new Error("companion missing");
  const [released] = await db
    .insert(bookings)
    .values({ shopId: at.shop.id, tripId: at.trip.id, personId: companion.id, bookedAs: "diver" })
    .returning();
  if (!released) throw new Error("released seat missing");
  await db.insert(checkoutBookingsOfEitherPurpose).values({
    shopId: at.shop.id,
    checkoutId: at.checkout.id,
    bookingId: released.id,
    tripCents: 0,
  });
}

async function fixture(seatsCovered: 1 | 2 = 1, paid: "before" | "after_cancel" = "before") {
  const db = await unseededTestDb();
  const [shop] = await db
    .insert(shops)
    .values({ name: "Dash Shop", slug: "dash-shop", timezone: "UTC" })
    .returning();
  if (!shop) throw new Error("shop missing");
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Payer" })
    .returning();
  if (!person) throw new Error("person missing");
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
  const [booking] = await db
    .insert(bookings)
    .values({ shopId: shop.id, tripId: trip.id, personId: person.id, bookedAs: "diver" })
    .returning();
  if (!booking) throw new Error("booking missing");
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: shop.id,
      tripId: trip.id,
      currency: "usd",
      amountPerDiverCents: 10_000,
      totalCents: 10_000,
      settledTotalCents: 10_000,
      taxCents: 0,
      status: "completed",
      stripeAccountId: "acct_dash",
      stripeSessionId: "cs_dash",
      stripePaymentIntentId: "pi_dash",
      completedAt: new Date("2026-07-21T13:30:00Z"),
    })
    .returning();
  if (!checkout) throw new Error("checkout missing");
  await db
    .insert(checkoutBookingsOfEitherPurpose)
    .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: booking.id, tripCents: 10_000 });
  if (seatsCovered === 2) await coverReleasedSeat(db, { shop, trip, checkout });
  await db.transaction((tx) => recordCheckoutCollection(tx, shop.id, checkout.id));
  const receipt = {
    shopId: shop.id,
    bookingId: booking.id,
    status: "paid",
    amountCents: 10_000,
    currency: "usd",
    provider: "stripe",
    providerRef: checkout.stripeSessionId,
  } as const;
  if (paid === "before") await setBookingPayment(db, receipt);
  else {
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id));
    await db.transaction((tx) =>
      setBookingPaymentIfNotFinal(tx, {
        ...receipt,
        operation: "checkout_settled",
        receiptSource: { checkoutId: checkout.id },
      }),
    );
  }
  const refund = (amountRefundedCents: number, at: string) =>
    recordStripeChargeRefund(db, {
      stripeAccountId: "acct_dash",
      paymentIntentId: "pi_dash",
      chargeId: "ch_dash",
      amountRefundedCents,
      occurredAt: new Date(at),
    });
  const refundedCents = async () => {
    const [row] = await db
      .select({ refundedCents: checkoutsOfEitherPurpose.refundedCents })
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkout.id));
    return row?.refundedCents;
  };
  return { db, shop, booking, checkout, refund, refundedCents };
}

describe("a dashboard refund of money that landed on a canceled seat", () => {
  it("clears the desk's hold once the whole charge is back, and not before", async () => {
    const f = await fixture(1, "after_cancel");
    const holdStatus = async () =>
      (
        await f.db
          .select({ status: paymentOperationIntents.status })
          .from(paymentOperationIntents)
          .where(eq(paymentOperationIntents.bookingId, f.booking.id))
      ).map((row) => row.status);
    expect(await holdStatus()).toEqual(["started"]);
    await f.refund(4_000, "2026-07-21T14:00:00Z");
    expect(await holdStatus()).toEqual(["started"]);
    await f.refund(10_000, "2026-07-21T15:00:00Z");
    expect(await f.refundedCents()).toBe(10_000);
    expect(await holdStatus()).toEqual(["succeeded"]);
  });
});

describe("a dashboard refund of a single-seat checkout", () => {
  it("keeps the seat boardable after a partial refund and counts a bigger total once", async () => {
    const f = await fixture();
    expect(await f.refund(4_000, "2026-07-21T14:00:00Z")).toMatchObject({
      status: "checkout_refunded",
    });
    expect(await getBookingPayment(f.db, f.shop.id, f.booking.id)).toMatchObject({
      status: "partly_refunded",
      amountCents: 6_000,
    });
    // Stripe's cumulative figure: the second refund is 3_000 more, not 7_000.
    expect(await f.refund(7_000, "2026-07-21T15:00:00Z")).toMatchObject({
      status: "checkout_refunded",
    });
    expect(await f.refundedCents()).toBe(7_000);
    expect(await getBookingPayment(f.db, f.shop.id, f.booking.id)).toMatchObject({
      status: "partly_refunded",
      amountCents: 3_000,
    });
  });

  it("counts nothing for a replay or an older event that arrives late", async () => {
    const f = await fixture();
    await f.refund(7_000, "2026-07-21T15:00:00Z");
    expect(await f.refund(7_000, "2026-07-21T15:00:00Z")).toEqual({ status: "already_recorded" });
    expect(await f.refund(4_000, "2026-07-21T14:00:00Z")).toEqual({ status: "already_recorded" });
    expect(await f.refundedCents()).toBe(7_000);
    expect(await getBookingPayment(f.db, f.shop.id, f.booking.id)).toMatchObject({
      status: "partly_refunded",
      amountCents: 3_000,
    });
  });

  it("never counts more than was captured, and a full refund marks the seat refunded", async () => {
    const f = await fixture();
    expect(await f.refund(12_000, "2026-07-21T14:00:00Z")).toMatchObject({
      status: "checkout_refunded",
    });
    expect(await f.refundedCents()).toBe(10_000);
    expect(await getBookingPayment(f.db, f.shop.id, f.booking.id)).toMatchObject({
      status: "refunded",
      amountCents: 0,
    });
    // A refund after a full one, even a nonsensical one, moves nothing.
    expect(await f.refund(12_000, "2026-07-21T16:00:00Z")).toEqual({ status: "already_recorded" });
  });

  it("lands on the one seat still holding money when the checkout covered two", async () => {
    const f = await fixture(2);
    expect(await f.refund(4_000, "2026-07-21T14:00:00Z")).toMatchObject({
      status: "checkout_refunded",
    });
    expect(await getBookingPayment(f.db, f.shop.id, f.booking.id)).toMatchObject({
      status: "partly_refunded",
      amountCents: 6_000,
    });
  });

  it("waits two days for a checkout still pending here, then leaves it for a person", async () => {
    const f = await fixture();
    await f.db
      .update(checkoutsOfEitherPurpose)
      .set({ status: "pending", completedAt: null })
      .where(eq(checkoutsOfEitherPurpose.shopId, f.shop.id));
    const occurredAt = new Date("2026-07-21T14:00:00Z");
    const input = {
      stripeAccountId: "acct_dash",
      paymentIntentId: "pi_dash",
      chargeId: "ch_pending",
      amountRefundedCents: 4_000,
      occurredAt,
    };
    const hours = (n: number) => new Date(occurredAt.getTime() + n * 60 * 60 * 1000);
    const parked = () =>
      f.db
        .select({
          checkoutId: paymentOperationIntents.checkoutId,
          orderId: paymentOperationIntents.orderId,
          note: paymentOperationIntents.errorMessage,
        })
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.stripeObjectId, "ch_pending"));

    expect(await recordStripeChargeRefund(f.db, { ...input, now: hours(47) })).toEqual({
      status: "deferred",
    });
    expect(await parked()).toEqual([]);

    expect(await recordStripeChargeRefund(f.db, { ...input, now: hours(48) })).toEqual({
      status: "parked",
    });
    expect(await parked()).toEqual([
      { checkoutId: f.checkout.id, orderId: null, note: "unrecorded_refund:4000" },
    ]);
    expect(await f.refundedCents()).toBe(0);

    expect(await recordStripeChargeRefund(f.db, { ...input, now: hours(49) })).toEqual({
      status: "parked",
    });
    expect(await parked()).toHaveLength(1);
  });

  it("answers not_found for a charge DiveDay never raised", async () => {
    const f = await fixture();
    expect(
      await recordStripeChargeRefund(f.db, {
        stripeAccountId: "acct_dash",
        paymentIntentId: "pi_unknown",
        chargeId: "ch_x",
        amountRefundedCents: 100,
        occurredAt: new Date("2026-07-21T14:00:00Z"),
      }),
    ).toEqual({ status: "not_found" });
    // Another shop's account never reaches this checkout.
    expect(
      await recordStripeChargeRefund(f.db, {
        stripeAccountId: "acct_other",
        paymentIntentId: "pi_dash",
        chargeId: "ch_x",
        amountRefundedCents: 100,
        occurredAt: new Date("2026-07-21T14:00:00Z"),
      }),
    ).toEqual({ status: "not_found" });
    expect(await f.refundedCents()).toBe(0);
  });
});
