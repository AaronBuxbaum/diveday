import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { countingShopContext } from "@/test/query-count";
import { DEPOSIT_CENTS, seatPaidByTwoCheckouts } from "@/test/seat-paid-by-two-checkouts";
import {
  bookingPaymentsFor,
  getBookingPayment,
  paymentEntries,
  paymentsByBooking,
  setBookingPaymentIfNotFinal,
  setSeatSource,
} from "./payments";

const ctx = fileScopedShopContext();

const CASH = {
  status: "paid",
  currency: "usd",
  source: { from: "hand", holds: 9_000 },
} as const;

describe("a payment that is not written", () => {
  it("on a seat of another shop", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    expect(
      await setSeatSource(ctx.db, { ...CASH, shopId: randomUUID(), bookingId: two.bookingId }),
    ).toBeNull();
    expect(await two.seat()).toBeNull();
  });

  it("by hand on a cancelled seat", async () => {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, two.bookingId));
    const { shopId, bookingId } = two;
    expect(await setSeatSource(ctx.db, { ...CASH, shopId, bookingId })).toBeNull();
    expect(await two.seat()).toBeNull();
  });
});

describe("a card receipt that names no Stripe object", () => {
  async function settledWithoutAStripeObject() {
    const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
    await two.pay("deposit");
    const settle = () =>
      ctx.db.transaction((tx) =>
        setBookingPaymentIfNotFinal(tx, {
          shopId: two.shopId,
          bookingId: two.bookingId,
          status: "paid",
          amountCents: 7_000,
          currency: "usd",
          provider: "stripe",
          operation: "checkout_settled",
          receiptSource: { checkoutId: two.checkoutIds.balance },
        }),
      );
    return { two, settle };
  }

  it("is refused by the database, and leaves the seat as it was", async () => {
    const { two, settle } = await settledWithoutAStripeObject();
    await expect(settle()).rejects.toThrow('Failed query: insert into "booking_payment_events"');
    expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });
  });

  it("is refused on a cancelled seat before the desk is asked to settle it", async () => {
    const { two, settle } = await settledWithoutAStripeObject();
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, two.bookingId));
    await expect(settle()).rejects.toThrow("the Stripe object a card receipt names");
    expect(await two.seat()).toMatchObject({ status: "deposit_paid", amountCents: DEPOSIT_CENTS });
  });
});

it("asks the database nothing for no seats, and once for some", async () => {
  const { db, shop, statements, reset } = await countingShopContext();
  for (const read of [bookingPaymentsFor, paymentsByBooking]) {
    reset();
    expect(await read(db, shop.id, [])).toEqual(new Map());
    expect(statements).toEqual([]);
    await read(db, shop.id, [randomUUID()]);
    expect(statements).toHaveLength(1);
  }
});

describe("payment entries set directly", () => {
  const seat = { shopId: randomUUID(), bookingId: randomUUID(), currency: "usd" } as const;

  it("refuses money from a provider when no checkout or order holds it", () => {
    expect(() =>
      paymentEntries({ ...seat, status: "paid", amountCents: 1, provider: "stripe" }),
    ).toThrow("a stripe payment names the checkout or order that holds it");
  });

  it("reads a provider's entry with no money in it as a decision, not as cash", () => {
    const [refunded] = paymentEntries({
      ...seat,
      status: "refunded",
      amountCents: 9_000,
      provider: "stripe",
    });
    expect(refunded).toMatchObject({ sourceKind: "decision", operation: "checkout_settled" });
    const [byHand] = paymentEntries({ ...seat, status: "paid", amountCents: 9_000 });
    expect(byHand).toMatchObject({ sourceKind: "hand", operation: "manual_mark" });
  });

  it("stamps an entry with when it was reached, else when it was made", () => {
    const createdAt = new Date("2026-01-02T00:00:00Z");
    const updatedAt = new Date("2026-01-03T00:00:00Z");
    const [both, made, neither] = paymentEntries([
      { ...seat, status: "waived", createdAt, updatedAt },
      { ...seat, status: "waived", createdAt },
      { ...seat, status: "waived" },
    ]);
    expect(both).toMatchObject({ occurredAt: updatedAt, createdAt });
    expect(made).toMatchObject({ occurredAt: createdAt, createdAt });
    expect(neither).not.toHaveProperty("createdAt");
  });
});

it("reads no payment for a seat of another shop", async () => {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id);
  await two.pay("deposit");
  expect(await getBookingPayment(ctx.db, randomUUID(), two.bookingId)).toBeNull();
});
