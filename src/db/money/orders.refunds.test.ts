import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orders, paymentOperationIntents } from "@/db/schema";
import type {
  InvoiceLookupResult,
  InvoicingProvider,
  RefundInvoiceResult,
} from "@/lib/money/payments/invoicing";
import { nowDate } from "@/lib/time/clock";
import { dbNowPlus, fileScopedShopContext } from "@/test/db";
import { sourcesDisagreeBecause } from "@/test/seat-source-check";
import { createOrder, getOrder, refreshOrderStatus, refundOrder } from "./orders";
import {
  connectedShop,
  fakeInvoicing,
  invoiceIdOf,
  lineItems,
  markOrderPaidByInvoiceId,
  orderContextFor,
} from "./orders.test-support";
import { startPaymentOperation } from "./payment-operations";
import { getBookingPayment } from "./payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

const fileCtx = fileScopedShopContext();
const orderContext = orderContextFor(fileCtx);

describe("orders", () => {
  it("refunds a paid order and reopens the linked booking payment gate", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await upsertShopStripeAccount(db, shop.id, "acct_123");
    await setShopStripeAccountStatus(db, "acct_123", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      fakeInvoicing({
        async retrieveInvoice(): Promise<InvoiceLookupResult> {
          return {
            status: "ok",
            invoice: {
              status: "paid",
              hostedInvoiceUrl: null,
              invoicePdfUrl: null,
              amountPaidCents: 22_000,
              totalCents: 22_000,
              taxCents: 0,
            },
          };
        },
        async refundInvoice(): Promise<RefundInvoiceResult> {
          return { status: "refunded", refundId: "re_1" };
        },
      }),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");

    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), result.order.totalCents);
    const refunded = await refundOrder(db, shop.id, result.order.id, fakeInvoicing());
    if (refunded.status !== "refunded")
      throw new Error(`expected a refund, got ${refunded.status}`);
    expect(refunded.order.amountPaidCents).toBe(0);
    expect(refunded.order.refundedAt).not.toBeNull();
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      status: "refunded",
      providerRef: invoiceIdOf(result.order),
    });
    expect(await refundOrder(db, shop.id, result.order.id, fakeInvoicing())).toEqual({
      status: "not_paid",
    });
  });

  /**
   * A pass-through fee is money collected for a third party, so a
   * partial refund gives back that slice of the levy too. It used to stay whole
   * through every refund, and the monthly report subtracts it from revenue in
   * full — so an order refunded far enough subtracted a fee the shop no longer
   * held, and net revenue could go negative on nothing but arithmetic.
   */
  it("prorates the pass-through fee across a partial refund", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems: [
          {
            kind: "trip_fee" as const,
            description: "Two-tank charter",
            quantity: 1,
            unitAmountCents: 18_000,
          },
          {
            kind: "pass_through_fee" as const,
            description: "Park fee",
            quantity: 1,
            unitAmountCents: 2_000,
          },
        ],
      },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    expect(result.order.passThroughCents).toBe(2_000);

    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 20_000);
    const refunded = await refundOrder(db, shop.id, result.order.id, fakeInvoicing(), {
      amountCents: 5_000,
    });
    if (refunded.status !== "refunded")
      throw new Error(`expected a refund, got ${refunded.status}`);

    // A quarter of the order came back, so a quarter of the levy did too.
    expect(refunded.order.status).toBe("partly_refunded");
    expect(refunded.order.amountPaidCents).toBe(15_000);
    expect(refunded.order.passThroughCents).toBe(1_500);
  });

  it("leaves no pass-through fee behind on a full refund", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems: [
          {
            kind: "trip_fee" as const,
            description: "Two-tank charter",
            quantity: 1,
            unitAmountCents: 18_000,
          },
          {
            kind: "pass_through_fee" as const,
            description: "Park fee",
            quantity: 1,
            unitAmountCents: 2_000,
          },
        ],
      },
      fakeInvoicing(),
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), 20_000);

    const refunded = await refundOrder(db, shop.id, result.order.id, fakeInvoicing());
    if (refunded.status !== "refunded")
      throw new Error(`expected a refund, got ${refunded.status}`);
    expect(refunded.order.amountPaidCents).toBe(0);
    expect(refunded.order.passThroughCents).toBe(0);
  });

  // The same repeated-tap exposure `refundBookingOnCancellation` has (see
  // src/db/money/refunds.test.ts): the guard is `status !== "paid"`, and the test
  // above passes a *fresh* provider to each call, so it can only prove the
  // second call returns null — never that Stripe was left alone. One provider
  // across both calls is what actually holds "the diver's money moves once".
  it("asks Stripe for the refund once, however many times refundOrder is called", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    let refundInvoiceCalls = 0;
    const invoicing = fakeInvoicing({
      async refundInvoice(): Promise<RefundInvoiceResult> {
        refundInvoiceCalls += 1;
        return { status: "refunded", refundId: "re_once" };
      },
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      invoicing,
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), result.order.totalCents);

    expect((await refundOrder(db, shop.id, result.order.id, invoicing)).status).toBe("refunded");
    expect(refundInvoiceCalls).toBe(1);

    // Second attempt: already refunded, so it never reaches the provider and
    // the order is left exactly as the first refund settled it.
    expect(await refundOrder(db, shop.id, result.order.id, invoicing)).toEqual({
      status: "not_paid",
    });
    expect(refundInvoiceCalls).toBe(1);
    const [row] = await db.select().from(orders).where(eq(orders.id, result.order.id));
    expect(row).toMatchObject({ status: "refunded", amountPaidCents: 0 });
  });

  /**
   * PAY-L3. The test above only proves the *sequential* case: the first refund
   * has fully settled (`status: "refunded"`) before the second tap is read, so
   * the plain `status !== "paid"` read is enough to turn it away. The exposure
   * is the window that read cannot see — a second attempt landing while the
   * first one is still inside its Stripe round trip, with the order row still
   * saying `paid`. Both attempts pass the check, both mint their own intent
   * (so their own distinct `Idempotency-Key`, deliberately — PAY-C1), and both
   * reach Stripe. Only Stripe's own over-refund rejection stops the money
   * moving twice, which is a second network round trip's worth of trust in a
   * refusal we can make locally.
   *
   * **What PGlite can and cannot prove here.** It is single-connection, so
   * this is not two transactions genuinely contending on the order row — the
   * `FOR UPDATE` in `claimOrderRefund` takes an uncontended lock and returns
   * immediately (same limitation documented in `src/db/bookings/bookings/` and
   * `src/db/money/money-replay.test.ts`; real contention needs the real-Postgres CI
   * job, HD-19). What it proves exactly is the *ordering* the lock exists to
   * impose: the second attempt is driven re-entrantly from inside the first
   * one's Stripe call — precisely the mid-flight window, after the first
   * attempt's intent has committed and before its order update has — and must
   * be refused locally, with a code, before the provider is asked again.
   */
  it("refuses a second refund that lands while the first is still at Stripe", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    let orderId = "";
    let refundInvoiceCalls = 0;
    let midFlight: Awaited<ReturnType<typeof refundOrder>> | null = null;
    const invoicing: InvoicingProvider = fakeInvoicing({
      async refundInvoice(): Promise<RefundInvoiceResult> {
        refundInvoiceCalls += 1;
        // The second staff tap, arriving while this first one is still in
        // flight. It must never reach this provider again.
        if (refundInvoiceCalls === 1) {
          midFlight = await refundOrder(db, shop.id, orderId, invoicing);
        }
        return { status: "refunded", refundId: `re_${refundInvoiceCalls}` };
      },
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      invoicing,
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    orderId = result.order.id;
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), result.order.totalCents);

    const first = await refundOrder(db, shop.id, orderId, invoicing);

    expect(first.status).toBe("refunded");
    expect(midFlight).toEqual({ status: "in_progress" });
    expect(refundInvoiceCalls).toBe(1);
    const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(row).toMatchObject({ status: "refunded", amountPaidCents: 0 });
    // One refund intent, not two: the refused attempt never claimed one, so
    // the money trail shows a single attempt against this order.
    const intents = await db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.orderId, orderId));
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ kind: "refund", status: "succeeded" });
  });

  /**
   * The other half of the same guard: a claim is a short-lived guard for one
   * Stripe round trip, never a permanent lock a crashed process can leave on
   * an order forever. Same self-healing rule (and the same `PAYMENT_CLAIM_STALE_AFTER_MS`
   * horizon) `claimBookingsForCheckout` already applies to a booking's
   * checkout claim. Past that horizon Stripe's over-refund rejection is the
   * gate again, which is exactly where this started — the local lock is a
   * second gate, never a replacement for it.
   */
  it("stops blocking once an abandoned refund attempt goes stale", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    let refundInvoiceCalls = 0;
    const invoicing = fakeInvoicing({
      async refundInvoice(): Promise<RefundInvoiceResult> {
        refundInvoiceCalls += 1;
        return { status: "refunded", refundId: "re_after_stale" };
      },
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      invoicing,
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), result.order.totalCents);

    // A process that died mid-refund: its intent is still `started` and will
    // never resolve itself.
    await startPaymentOperation(db, {
      shopId: shop.id,
      kind: "refund",
      orderId: result.order.id,
    });
    expect(await refundOrder(db, shop.id, result.order.id, invoicing)).toEqual({
      status: "in_progress",
    });
    expect(refundInvoiceCalls).toBe(0);

    // Treat that abandoned intent as stale even though it just started. The
    // bound is read off the *database's* clock, the one that stamped
    // `started_at` — the frozen `DIVEDAY_CLOCK` never reaches it, so a bound
    // derived from `nowDate()` would compare two different clocks (see `dbNow`
    // in src/test/db.ts, and `claimBookingsForCheckout`'s identical option).
    expect(
      (
        await refundOrder(db, shop.id, result.order.id, invoicing, {
          staleBefore: await dbNowPlus(db, 1_000),
        })
      ).status,
    ).toBe("refunded");
    expect(refundInvoiceCalls).toBe(1);
    // The abandoned intent is left exactly as the dead process left it — this
    // guard ignores it, it does not rewrite someone else's money trail.
    const stillStarted = await db
      .select({ status: paymentOperationIntents.status })
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.orderId, result.order.id),
          eq(paymentOperationIntents.status, "started"),
        ),
      );
    expect(stillStarted).toHaveLength(1);
  });

  it("refuses an order that belongs to another shop without asking Stripe", async () => {
    const { db, shop, entry, staff } = await orderContext();
    await connectedShop(db, shop.id);
    let refundInvoiceCalls = 0;
    const invoicing = fakeInvoicing({
      async refundInvoice(): Promise<RefundInvoiceResult> {
        refundInvoiceCalls += 1;
        return { status: "refunded", refundId: "re_cross_tenant" };
      },
    });
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      invoicing,
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), result.order.totalCents);

    expect(await refundOrder(db, crypto.randomUUID(), result.order.id, invoicing)).toEqual({
      status: "not_found",
    });
    expect(refundInvoiceCalls).toBe(0);
  });
});

/**
 * **Half a refund is what a shop actually gives**.
 *
 * Four ordinary things were impossible while every refund was total: a policy
 * step rather than a cliff, returning the fare and keeping the non-refundable
 * fee, releasing one diver out of a party that booked on one shared checkout,
 * and the goodwill part-refund after weather cuts a boat short. Stripe has
 * supported partial refunds the whole time; the limit was ours.
 *
 * The order is $220 (`lineItems`), so the arithmetic below is readable on
 * sight.
 */
describe("orders — a partial refund", () => {
  async function paidOrder(invoicing = fakeInvoicing(), { fresh = false } = {}) {
    const { db, shop, entry, staff } = await orderContext({ fresh });
    await connectedShop(db, shop.id);
    const result = await createOrder(
      db,
      {
        shopId: shop.id,
        personId: entry.person.id,
        createdByPersonId: staff,
        bookingId: entry.booking.id,
        lineItems,
      },
      invoicing,
    );
    if (!result.ok) throw new Error("expected order creation to succeed");
    await markOrderPaidByInvoiceId(db, invoiceIdOf(result.order), result.order.totalCents);
    return { db, shop, entry, order: result.order };
  }

  it("sends back part of the money and leaves the rest with the shop", async () => {
    const { db, shop, entry, order } = await paidOrder();
    const refunded = await refundOrder(db, shop.id, order.id, fakeInvoicing(), {
      amountCents: 5_000,
    });
    if (refunded.status !== "refunded")
      throw new Error(`expected a refund, got ${refunded.status}`);
    expect(refunded.order).toMatchObject({
      status: "partly_refunded",
      amountPaidCents: 17_000,
      refundedCents: 5_000,
    });
    // Stamped on the *first* money to come back, not only on the last.
    expect(refunded.order.refundedAt).not.toBeNull();
    // The seat still reads as money-in, at what is left of it.
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      status: "partly_refunded",
      amountCents: 17_000,
      providerRef: order.stripeInvoiceId,
    });
  });

  // Both of these are the same defect seen from two sides: `refundOrder` has
  // to commit its claim before calling Stripe, so the order snapshot it holds
  // afterwards is arbitrarily old — and writing figures derived from it as
  // *absolutes* made `applyOrderUpdate`'s own `FOR UPDATE` decorative.
  it("adds up two refunds that overlap, instead of the later erasing the earlier", async () => {
    sourcesDisagreeBecause("the racing refund is a bare update of the order");
    const { db, shop, order } = await paidOrder();
    // A second refund lands while this one is at Stripe — exactly the window
    // the claim's lock cannot cover, since it commits before the network call.
    const racing = fakeInvoicing({
      async refundInvoice(_account, _invoice, _key, amountCents): Promise<RefundInvoiceResult> {
        await db
          .update(orders)
          .set({
            status: "partly_refunded",
            refundedAt: nowDate(),
            amountPaidCents: 15_000,
            refundedCents: 7_000,
          })
          .where(eq(orders.id, order.id));
        return { status: "refunded", refundId: "re_racing", amountCents };
      },
    });

    const outcome = await refundOrder(db, shop.id, order.id, racing, { amountCents: 5_000 });

    if (outcome.status !== "refunded") throw new Error(`expected a refund, got ${outcome.status}`);
    // 7,000 already back + 5,000 now = 12,000, against the row as it stands —
    // not 5,000 computed from a snapshot that never saw the other refund.
    expect(outcome.order).toMatchObject({
      status: "partly_refunded",
      refundedCents: 12_000,
      amountPaidCents: 10_000,
    });
  });

  it("never reverses twice when Stripe left the first refund unanswered", async () => {
    const { db, shop, order } = await paidOrder();
    let calls = 0;
    const invoicing = (status: "unanswered" | "refunded") =>
      fakeInvoicing({
        async refundInvoice(_a, _i, _k, amountCents): Promise<RefundInvoiceResult> {
          calls += 1;
          return status === "refunded"
            ? { status, refundId: "re_second", amountCents }
            : { status };
        },
      });

    // A timeout after the refund went out: Stripe may have reversed it. A
    // `failed` here let the second press mint a fresh idempotency key.
    expect(
      await refundOrder(db, shop.id, order.id, invoicing("unanswered"), { amountCents: 5_000 }),
    ).toEqual({ status: "needs_reconciliation" });
    expect(
      await refundOrder(db, shop.id, order.id, invoicing("refunded"), {
        staleBefore: await dbNowPlus(db, 1_000),
        amountCents: 5_000,
      }),
    ).toEqual({ status: "needs_reconciliation" });
    expect(calls).toBe(1);
    const [intent] = await db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.orderId, order.id));
    expect(intent).toMatchObject({ status: "started", errorMessage: "unanswered" });
  });

  it("refuses rather than reverses again when Stripe already paid out on a stalled attempt", async () => {
    const { db, shop, order } = await paidOrder();
    // An attempt that reached Stripe and died before its local write: the
    // intent still reads `started`, and carries the refund id as durable
    // evidence money moved.
    const stalled = await startPaymentOperation(db, {
      shopId: shop.id,
      kind: "refund",
      orderId: order.id,
    });
    await db
      .update(paymentOperationIntents)
      .set({ stripeObjectId: "re_already_sent" })
      .where(eq(paymentOperationIntents.id, stalled.id));

    const asked: number[] = [];
    const counting = fakeInvoicing({
      async refundInvoice(_a, _i, _k, amountCents): Promise<RefundInvoiceResult> {
        asked.push(amountCents ?? -1);
        return { status: "refunded", refundId: "re_second", amountCents };
      },
    });

    // Past the horizon, so the ordinary in-progress guard has let go — the
    // bound is read off the *database's* clock, which the frozen app clock
    // never reaches (see `dbNow`, and the sibling abandoned-intent test above).
    const outcome = await refundOrder(db, shop.id, order.id, counting, {
      staleBefore: await dbNowPlus(db, 1_000),
      amountCents: 5_000,
    });

    // A full refund had Stripe's own over-refund rejection behind it. A
    // partial leaves refundable balance on the charge, so nothing but this
    // stops a second real payout.
    expect(outcome).toEqual({ status: "needs_reconciliation" });
    expect(asked).toEqual([]);
    expect((await getOrder(db, shop.id, order.id))?.order).toMatchObject({
      status: "paid",
      amountPaidCents: 22_000,
      refundedCents: 0,
    });
  });

  it("refreshes a part-refunded order's links without undoing the refund", async () => {
    // Stripe leaves the invoice `paid` and its `amount_paid` at the full figure
    // after a refund, so a refresh used to log an illegal transition and drop
    // the URLs it was pressed for.
    const { db, shop, order } = await paidOrder();
    await refundOrder(db, shop.id, order.id, fakeInvoicing(), { amountCents: 5_000 });
    const stripeSaysPaid = fakeInvoicing({
      async retrieveInvoice(): Promise<InvoiceLookupResult> {
        return {
          status: "ok",
          invoice: {
            status: "paid",
            totalCents: 22_000,
            amountPaidCents: 22_000,
            hostedInvoiceUrl: "https://stripe.test/refreshed",
            invoicePdfUrl: "https://stripe.test/refreshed.pdf",
            taxCents: 0,
          },
        };
      },
    });

    const refreshed = await refreshOrderStatus(db, shop.id, order.id, stripeSaysPaid);

    // The links arrive; the refund is untouched.
    expect(refreshed).toMatchObject({
      status: "partly_refunded",
      amountPaidCents: 17_000,
      refundedCents: 5_000,
      hostedInvoiceUrl: "https://stripe.test/refreshed",
      invoicePdfUrl: "https://stripe.test/refreshed.pdf",
    });
  });

  it("passes the amount to Stripe, and passes nothing at all for a full refund", async () => {
    const seen: (number | undefined)[] = [];
    const watching = () =>
      fakeInvoicing({
        async refundInvoice(_account, _invoice, _key, amountCents): Promise<RefundInvoiceResult> {
          seen.push(amountCents);
          return { status: "refunded", refundId: `re_${seen.length}`, amountCents };
        },
      });
    const { db, shop, order } = await paidOrder();
    await refundOrder(db, shop.id, order.id, watching(), { amountCents: 5_000 });
    await refundOrder(db, shop.id, order.id, watching());
    // An absent amount is Stripe's own "all of it" — never the full figure
    // spelled out, which would be a different request it could reject.
    expect(seen).toEqual([5_000, undefined]);
  });

  it("can be refunded again, down to zero, and then refuses", async () => {
    const { db, shop, entry, order } = await paidOrder();
    await refundOrder(db, shop.id, order.id, fakeInvoicing(), { amountCents: 20_000 });
    const rest = await refundOrder(db, shop.id, order.id, fakeInvoicing(), { amountCents: 2_000 });
    if (rest.status !== "refunded") throw new Error(`expected a refund, got ${rest.status}`);
    expect(rest.order).toMatchObject({
      status: "refunded",
      amountPaidCents: 0,
      refundedCents: 22_000,
    });
    expect(await getBookingPayment(db, shop.id, entry.booking.id)).toMatchObject({
      status: "refunded",
      amountCents: 0,
    });
    // Nothing left to give back.
    expect(await refundOrder(db, shop.id, order.id, fakeInvoicing())).toEqual({
      status: "not_paid",
    });
  });

  it("refuses more than the order still holds, without asking Stripe", async () => {
    let calls = 0;
    const counting = fakeInvoicing({
      async refundInvoice(): Promise<RefundInvoiceResult> {
        calls += 1;
        return { status: "refunded", refundId: "re_over" };
      },
    });
    const { db, shop, order } = await paidOrder();
    expect(await refundOrder(db, shop.id, order.id, counting, { amountCents: 22_001 })).toEqual({
      status: "invalid_amount",
    });
    // And the bound follows the balance down, not the original charge.
    await refundOrder(db, shop.id, order.id, fakeInvoicing(), { amountCents: 20_000 });
    expect(await refundOrder(db, shop.id, order.id, counting, { amountCents: 2_001 })).toEqual({
      status: "invalid_amount",
    });
    expect(calls).toBe(0);
  });

  it.each([
    ["zero", 0],
    ["negative", -100],
    ["fractional", 12.5],
    ["unparseable", Number.NaN],
  ])("refuses a %s amount", async (_name, amountCents) => {
    const { db, shop, order } = await paidOrder();
    expect(await refundOrder(db, shop.id, order.id, fakeInvoicing(), { amountCents })).toEqual({
      status: "invalid_amount",
    });
  });

  it("records what Stripe says it reversed, not what was asked for", async () => {
    // Stripe is the authority on what actually moved (ADR
    // 20260806-stale-quote-and-refund-lock). A disagreement has to land in the
    // ledger as the truth rather than as silent drift between two systems.
    const { db, shop, order } = await paidOrder();
    const refunded = await refundOrder(
      db,
      shop.id,
      order.id,
      fakeInvoicing({
        async refundInvoice(): Promise<RefundInvoiceResult> {
          return { status: "refunded", refundId: "re_short", amountCents: 4_999 };
        },
      }),
      { amountCents: 5_000 },
    );
    if (refunded.status !== "refunded")
      throw new Error(`expected a refund, got ${refunded.status}`);
    expect(refunded.order).toMatchObject({ refundedCents: 4_999, amountPaidCents: 17_001 });
  });

  it("cannot be driven negative by a provider claiming more than the order holds", async () => {
    const { db, shop, order } = await paidOrder();
    const refunded = await refundOrder(
      db,
      shop.id,
      order.id,
      fakeInvoicing({
        async refundInvoice(): Promise<RefundInvoiceResult> {
          return { status: "refunded", refundId: "re_huge", amountCents: 999_999 };
        },
      }),
      { amountCents: 5_000 },
    );
    if (refunded.status !== "refunded")
      throw new Error(`expected a refund, got ${refunded.status}`);
    expect(refunded.order).toMatchObject({
      status: "refunded",
      amountPaidCents: 0,
      refundedCents: 22_000,
    });
  });

  it("still refuses a second refund racing the first", async () => {
    // The claim is per *order*, not per amount: two part-refunds are two
    // reversals and must serialize exactly as two full ones did (PAY-L3).
    const { db, shop, order } = await paidOrder(fakeInvoicing(), { fresh: true });
    let calls = 0;
    const slow = fakeInvoicing({
      async refundInvoice(): Promise<RefundInvoiceResult> {
        calls += 1;
        return { status: "refunded", refundId: `re_${calls}` };
      },
    });
    const [first, second] = await Promise.all([
      refundOrder(db, shop.id, order.id, slow, { amountCents: 1_000 }),
      refundOrder(db, shop.id, order.id, slow, { amountCents: 1_000 }),
    ]);
    const outcomes = [first.status, second.status].sort();
    expect(outcomes).toEqual(["in_progress", "refunded"]);
    expect(calls).toBe(1);
  });
});
