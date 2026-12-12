import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orders, peopleWithRemoved } from "@/db/schema";
import type { PaymentSource, PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { paymentSourceAhead } from "./stripe-payment-targets";

const ctx = fileScopedShopContext();

function stripeAnswering(answer: PaymentSource) {
  const calls: Array<[string, string]> = [];
  const lookup: PaymentSourceLookup = {
    async findSource(account, pi) {
      calls.push([account, pi]);
      return answer;
    },
  };
  return { lookup, calls };
}

const ref = { stripeAccountId: "acct_ahead", paymentIntentId: "pi_ahead" };

describe("paymentSourceAhead", () => {
  it("asks Stripe once, up front, and hands its answer back as data", async () => {
    const answer = { status: "checkout_session", stripeSessionId: "cs_ahead" } as const;
    const { lookup, calls } = stripeAnswering(answer);
    const ahead = await paymentSourceAhead(ctx.db, ref, lookup);
    expect(calls).toEqual([["acct_ahead", "pi_ahead"]]);
    expect(await ahead.findSource("acct_ahead", "pi_ahead")).toEqual(answer);
    expect(calls).toHaveLength(1);
  });

  it("asks Stripe nothing when a local row already carries the PaymentIntent", async () => {
    const { db, shop } = ctx;
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!person) throw new Error("seeded person missing");
    await db.insert(orders).values({
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: person.id,
      status: "paid",
      paidAt: nowDate(),
      currency: "usd",
      totalCents: 10_000,
      amountPaidCents: 10_000,
      stripeAccountId: "acct_ahead",
      stripeCustomerId: "cus_ahead",
      stripeInvoiceId: "in_ahead",
      stripePaymentIntentId: "pi_ahead",
    });
    const { lookup, calls } = stripeAnswering({ status: "none" });
    const ahead = await paymentSourceAhead(db, ref, lookup);
    expect(calls).toEqual([]);
    expect(await ahead.findSource("acct_ahead", "pi_ahead")).toEqual({ status: "failed" });
  });

  it("asks Stripe nothing for an event that names no PaymentIntent", async () => {
    const { lookup, calls } = stripeAnswering({ status: "none" });
    const ahead = await paymentSourceAhead(ctx.db, null, lookup);
    expect(calls).toEqual([]);
    expect(await ahead.findSource("acct_ahead", "pi_ahead")).toEqual({ status: "failed" });
  });
});
