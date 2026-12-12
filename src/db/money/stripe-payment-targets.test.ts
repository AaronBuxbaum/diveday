import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, orders, peopleWithRemoved } from "@/db/schema";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertTip } from "@/test/tips";
import { findStripePaymentTarget, PaymentSourceLookupFailed } from "./stripe-payment-targets";

const ctx = fileScopedShopContext();

/** A paid invoiced order on `acct_demo`, with no PaymentIntent recorded yet. */
async function seededOrder() {
  const { db, shop } = ctx;
  const [person] = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  if (!person) throw new Error("seeded person missing");
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: person.id,
      status: "paid",
      paidAt: nowDate(),
      currency: "usd",
      totalCents: 10_000,
      amountPaidCents: 10_000,
      stripeAccountId: "acct_demo",
      stripeCustomerId: "cus_demo",
      stripeInvoiceId: "in_demo_target",
    })
    .returning();
  if (!order) throw new Error("order insert failed");
  // The Stripe ids as inserted, typed as present: this is an invoiced order.
  return {
    db,
    shop,
    order: { ...order, stripeAccountId: "acct_demo", stripeInvoiceId: "in_demo_target" },
  };
}

function lookupAnswering(answer: Awaited<ReturnType<PaymentSourceLookup["findSource"]>>) {
  const calls: Array<[string, string]> = [];
  const lookup: PaymentSourceLookup = {
    async findSource(account, pi) {
      calls.push([account, pi]);
      return answer;
    },
  };
  return { lookup, calls };
}

describe("findStripePaymentTarget", () => {
  it("asks Stripe once, then remembers the answer on the order", async () => {
    const { db, order } = await seededOrder();
    const { lookup, calls } = lookupAnswering({
      status: "invoice",
      stripeInvoiceId: order.stripeInvoiceId,
    });

    const first = await findStripePaymentTarget(
      db,
      { stripeAccountId: order.stripeAccountId, paymentIntentId: "pi_looked_up" },
      lookup,
    );
    expect(first).toMatchObject({ kind: "order", order: { id: order.id } });
    expect(calls).toEqual([[order.stripeAccountId, "pi_looked_up"]]);

    const second = await findStripePaymentTarget(
      db,
      { stripeAccountId: order.stripeAccountId, paymentIntentId: "pi_looked_up" },
      lookup,
    );
    expect(second).toMatchObject({ kind: "order", order: { id: order.id } });
    expect(calls).toHaveLength(1);
  });

  it("never matches a row on another connected account, even by its own PaymentIntent", async () => {
    const { db, order } = await seededOrder();
    await db
      .update(orders)
      .set({ stripePaymentIntentId: "pi_theirs" })
      .where(eq(orders.id, order.id));
    // Stripe, asked on the foreign account, names the same invoice id.
    const { lookup } = lookupAnswering({
      status: "invoice",
      stripeInvoiceId: order.stripeInvoiceId,
    });
    expect(
      await findStripePaymentTarget(
        db,
        { stripeAccountId: "acct_intruder", paymentIntentId: "pi_theirs" },
        lookup,
      ),
    ).toEqual({ kind: "none" });
  });

  it("answers none for a charge DiveDay never raised", async () => {
    const { db } = ctx;
    const { lookup } = lookupAnswering({ status: "none" });
    expect(
      await findStripePaymentTarget(
        db,
        { stripeAccountId: "acct_demo", paymentIntentId: "pi_x" },
        lookup,
      ),
    ).toEqual({ kind: "none" });
  });

  it("throws when Stripe cannot be asked, so the webhook is retried rather than dropped", async () => {
    const { db } = ctx;
    const { lookup } = lookupAnswering({ status: "failed" });
    await expect(
      findStripePaymentTarget(
        db,
        { stripeAccountId: "acct_demo", paymentIntentId: "pi_x" },
        lookup,
      ),
    ).rejects.toBeInstanceOf(PaymentSourceLookupFailed);
  });

  it("knows a tip's charge for what it is, and never asks Stripe about it", async () => {
    const { db, shop } = ctx;
    const [booking] = await db.select().from(bookings).where(eq(bookings.shopId, shop.id)).limit(1);
    if (!booking) throw new Error("seeded booking missing");
    await insertTip(db, {
      shopId: shop.id,
      bookingId: booking.id,
      status: "paid",
      stripeAccountId: "acct_demo",
      stripeSessionId: "cs_tip_target",
      stripePaymentIntentId: "pi_tip",
      currency: "usd",
      amountCents: 2_000,
    });
    const { lookup, calls } = lookupAnswering({ status: "failed" });

    expect(
      await findStripePaymentTarget(
        db,
        { stripeAccountId: "acct_demo", paymentIntentId: "pi_tip" },
        lookup,
      ),
    ).toMatchObject({
      kind: "tip",
      checkout: { purpose: "tip", stripeSessionId: "cs_tip_target" },
    });
    expect(calls).toEqual([]);
  });

  it("remembers a tip Stripe names, so the next event is local", async () => {
    const { db, shop } = ctx;
    const [booking] = await db.select().from(bookings).where(eq(bookings.shopId, shop.id)).limit(1);
    if (!booking) throw new Error("seeded booking missing");
    await insertTip(db, {
      shopId: shop.id,
      bookingId: booking.id,
      status: "paid",
      stripeAccountId: "acct_demo",
      stripeSessionId: "cs_tip_named",
      currency: "usd",
      amountCents: 2_000,
    });
    const { lookup, calls } = lookupAnswering({
      status: "checkout_session",
      stripeSessionId: "cs_tip_named",
    });
    const input = { stripeAccountId: "acct_demo", paymentIntentId: "pi_tip_named" };
    expect(await findStripePaymentTarget(db, input, lookup)).toMatchObject({ kind: "tip" });
    expect(await findStripePaymentTarget(db, input, lookup)).toMatchObject({ kind: "tip" });
    expect(calls).toHaveLength(1);
  });
});
