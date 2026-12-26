import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { bookings, orders } from "@/db/schema";
import {
  markOwedCancellationReturned,
  refundOwedCancellationByCard,
} from "@/features/money/owed-cancellation-refunds";
import { stripeWebhookHandlers } from "@/features/money/payments/stripe-webhook-handlers";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import { nowDate } from "@/lib/time/clock";
import { unseededTestDb } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { countQueries } from "@/test/query-count";
import { withRacingStatement } from "@/test/racing-statement";
import { insertBooking } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import {
  markCheckoutPaidBySessionId,
  startBalanceCheckout,
  startBookingCheckout,
} from "./checkouts";
import { consumeEntitlementsForBooking } from "./dive-packages";
import {
  divesSpent,
  FARE,
  failureOf,
  givePackage,
  moneyShop,
  owedSeat,
  paidSeat,
  paymentOf,
  seat,
  stripe,
} from "./money-races.test-support";
import { refundOrder } from "./orders";
import { fakeInvoicing } from "./orders.test-support";
import { discountCapReached } from "./promo-caps";
import { refundBookingOnShopCancellation } from "./refunds";


const pageFor = (w: { shopId: string; tripId: string; bookingId: string }) => ({
  shopId: w.shopId,
  tripId: w.tripId,
  bookingIds: [w.bookingId],
  customerEmail: "ana@example.com",
  successUrl: "https://shop.example/ok",
  cancelUrl: "https://shop.example/no",
  describeLine: () => "Reef",
});

const beforeReadingTheLastPage = /^select "fare_checkouts"/;

const owedMark = async (db: AppDb, bookingId: string) => {
  const [booking] = await db
    .select({ owed: bookings.cancellationRefundOwedAt })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  return booking?.owed ?? null;
};

describe("money, when the other side lands in between", () => {
  it("counts a capped code's uses in one statement", async () => {
    const db = await unseededTestDb();
    const shop = await moneyShop(db);
    const log = countQueries(db);
    await discountCapReached(log.db, {
      shopId: shop.shopId,
      source: "shop",
      promoId: shop.shopId,
      now: nowDate(),
    });
    const counting = log.statements.filter((statement) => statement.includes("count(*)"));
    expect(counting.length).toBeLessThanOrEqual(1);
  });

  it("opens no second card page for a seat the first page just paid", async () => {
    const db = await unseededTestDb();
    const w = await seat(db);
    const first = await startBookingCheckout(db, pageFor(w), stripe().provider);
    if (!first.ok) throw new Error(first.reason);
    const racing = withRacingStatement(db, beforeReadingTheLastPage, () =>
      markCheckoutPaidBySessionId(db, {
        stripeSessionId: first.checkout.stripeSessionId,
        settledTotalCents: FARE,
      }),
    );

    expect(await startBookingCheckout(racing, pageFor(w), stripe().provider)).toEqual({
      ok: false,
      reason: "already_paid",
    });
  });

  it("opens no second balance page for a balance the first page just paid", async () => {
    const db = await unseededTestDb();
    const w = await seat(db);
    const deposit = await openSeatCheckout(db, {
      shopId: w.shopId,
      tripId: w.tripId,
      bookingIds: [w.bookingId],
      cents: 3000,
      isDeposit: true,
      accountId: w.account,
      sessionId: "cs_deposit",
      paymentIntentId: "pi_deposit",
    });
    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: deposit.stripeSessionId,
      settledTotalCents: 3000,
    });
    const balance = (on: AppDb) =>
      startBalanceCheckout(
        on,
        { ...pageFor(w), bookingId: w.bookingId, describeLine: () => "Rest" },
        stripe().provider,
      );
    const first = await balance(db);
    if (!first.ok) throw new Error(first.reason);
    const racing = withRacingStatement(db, beforeReadingTheLastPage, () =>
      markCheckoutPaidBySessionId(db, {
        stripeSessionId: first.checkout.stripeSessionId,
        settledTotalCents: 7000,
      }),
    );

    expect(await balance(racing)).toEqual({ ok: false, reason: "already_paid" });
  });

  it("spends the next dive when another booking takes the one it chose", async () => {
    const db = await unseededTestDb();
    const shop = await moneyShop(db);
    const person = await shop.diver("ana");
    const seatIds: string[] = [];
    for (const title of ["Reef", "Wreck"]) {
      const trip = await shop.trip(title, { plannedDives: 2 });
      const booking = await insertBooking(db, {
        shopId: shop.shopId,
        tripId: trip.id,
        personId: person.id,
      });
      seatIds.push(booking.id);
    }
    await givePackage(db, shop, person.id, 6);
    const consume = (on: AppDb, bookingId: string) =>
      consumeEntitlementsForBooking(on, {
        shopId: shop.shopId,
        personId: person.id,
        bookingId,
        trip: { courseId: null, plannedDives: 2 },
      });
    const [reef = "", wreck = ""] = seatIds;
    const racing = withRacingStatement(db, /^update "dive_package_entitlements"/, () =>
      consume(db, wreck),
    );

    await consume(racing, reef);

    expect(await divesSpent(db, shop.shopId, seatIds)).toEqual([2, 2]);
  });

  it("keeps a seat owed when cash by hand is tapped over a card refund nobody answered", async () => {
    const db = await unseededTestDb();
    const w = await owedSeat(db);
    const silent = fakeCheckout({
      refundCheckoutSession: async () => ({ status: "unanswered" }),
    });
    await refundOwedCancellationByCard(db, w, silent);

    expect(
      await markOwedCancellationReturned(db, { ...w, personId: w.staffId, note: "Handed back" }),
    ).toBe("refund_pending");
    expect(await owedMark(db, w.bookingId)).not.toBeNull();
    expect((await paymentOf(db, w.bookingId))?.status).toBe("paid");
  });

  it("keeps a seat owed when its card refund fails before the tap finishes", async () => {
    const db = await unseededTestDb();
    const w = await owedSeat(db);
    const card = stripe();
    let failed: unknown;
    const racing = withRacingStatement(
      db,
      /order by "bookings"\."id" asc for update/,
      async (on) => {
        failed = await recordStripeRefundFailure(on, failureOf(w, card.refundId));
      },
      2,
    );

    await refundOwedCancellationByCard(racing, w, card.provider);

    expect(failed).toEqual({ status: "reversed" });
    expect((await paymentOf(db, w.bookingId))?.status).toBe("paid");
    expect(await owedMark(db, w.bookingId)).not.toBeNull();
  });

  it("leaves a failure that outruns its own refund for Stripe to deliver again", async () => {
    const db = await unseededTestDb();
    const w = await paidSeat(db);
    let early: string | undefined;
    await refundBookingOnShopCancellation(
      db,
      w,
      fakeCheckout({
        refundCheckoutSession: async () => {
          early = await stripeWebhookHandlers["charge.refund.updated"]({
            db,
            event: {
              id: "evt_early",
              type: "charge.refund.updated",
              account: w.account,
              data: {
                object: {
                  id: "re_early",
                  amount: FARE,
                  currency: "usd",
                  status: "failed",
                  payment_intent: w.paymentIntentId,
                },
              },
            },
            occurredAt: nowDate(),
            expectedLivemode: false,
            sourceLookup: { findSource: async () => ({ status: "failed" }) },
            logOutcome: () => {},
          });
          return { status: "refunded", refundId: "re_early" };
        },
      }),
    );
    expect(early).toBe("deferred");

    expect(await recordStripeRefundFailure(db, failureOf(w, "re_early"))).toEqual({
      status: "reversed",
    });
    expect((await paymentOf(db, w.bookingId))?.status).toBe("paid");
  });

  it("does the same for an invoice's refund", async () => {
    const db = await unseededTestDb();
    const shop = await moneyShop(db);
    const person = await shop.diver("ana");
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.shopId,
        personId: person.id,
        createdByPersonId: shop.staffId,
        status: "paid",
        paidAt: nowDate(),
        totalCents: FARE,
        amountPaidCents: FARE,
        currency: "usd",
        stripeAccountId: shop.account,
        stripeCustomerId: "cus_early",
        stripeInvoiceId: "in_early",
        stripePaymentIntentId: "pi_early",
      })
      .returning();
    if (!order) throw new Error("no order");
    const failure = failureOf({ account: shop.account, paymentIntentId: "pi_early" }, "re_inv");
    let early: unknown;
    await refundOrder(db, shop.shopId, order.id, {
      ...fakeInvoicing(),
      refundInvoice: async () => {
        early = await recordStripeRefundFailure(db, failure);
        return { status: "refunded", refundId: "re_inv" };
      },
    });

    expect(early).toEqual({ status: "deferred" });
  });
});
