import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBookingParty,
  restoreBooking,
  selfCancelBooking,
} from "@/db/bookings/bookings";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { getBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { recordSeatChange } from "@/db/platform/operations";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookings } from "@/db/schema";
import { editTrip } from "@/db/trips/trips";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { CheckoutProvider, RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { nowDate, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import {
  clearCancellationRefundOwed,
  markOwedCancellationReturned,
  refundCancelledSeat,
  refundOwedCancellationByCard,
} from "./owed-cancellation-refunds";
import { recordStripeRefundFailure } from "./refund-failures";

const ctx = fileScopedShopContext();
const PRICE = 15_000;

function checkout(refund: RefundCheckoutResult): CheckoutProvider {
  return {
    async createCheckoutSession() {
      return {
        status: "created",
        stripeSessionId: "cs_owed",
        stripeStatus: "open",
        paymentStatus: "unpaid",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_owed",
        amountTotalCents: PRICE,
        taxAmountCents: null,
        stripeCustomerId: null,
        expiresAt: new Date(nowMs() + 24 * 60 * 60 * 1000),
      };
    },
    async retrieveCheckoutSession() {
      return { status: "failed" };
    },
    async refundCheckoutSession() {
      return refund;
    },
  };
}

/** One diver on a reef trip with a 48-hour window (or none), paid by card or at the counter, then canceled. */
async function cancelledSeat(
  paidBy: "card" | "counter",
  windowHours: number | null = 48,
  by: "diver" | "shop" = "diver",
) {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  await editTrip(db, shop.id, reef.id, {
    title: reef.title,
    startsAt: reef.startsAt,
    endsAt: reef.endsAt,
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: PRICE,
    cancellationWindowHours: windowHours,
  });
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Ana Owed",
      email: "ana@example.com",
    },
  ]);
  if (!party.ok) throw new Error("booking failed");
  const bookingId = party.bookings[0].bookingId;
  if (paidBy === "card") {
    await upsertShopStripeAccount(db, shop.id, "acct_owed");
    await setShopStripeAccountStatus(db, "acct_owed", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const start = await startBookingCheckout(
      db,
      {
        shopId: shop.id,
        tripId: reef.id,
        bookingIds: [bookingId],
        customerEmail: "ana@example.com",
        successUrl: "https://diveday.example/return",
        cancelUrl: "https://diveday.example/cancel",
        describeLine: ({ tripTitle }) => tripTitle,
      },
      checkout({ status: "refunded", refundId: "re_seed" }),
    );
    if (!start.ok) throw new Error("checkout start failed");
    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: null,
    });
  } else {
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: PRICE,
      note: "cash at counter",
    });
  }
  const insideWindow = new Date(reef.startsAt.getTime() - 72 * 60 * 60 * 1000);
  if (by === "shop") await cancelBooking(db, shop.id, bookingId, { now: insideWindow });
  else await selfCancelBooking(db, { shopId: shop.id, bookingId, now: insideWindow });
  return {
    db,
    shopId: shop.id,
    bookingId,
    insideWindow,
    pastDeadline: new Date(reef.startsAt.getTime() - 60 * 60 * 1000),
  };
}

async function owed(shopId: string) {
  return listUnfinished(ctx.db, shopId, "owed_cancellation_refund");
}

describe("money a diver's own cancel left owed", () => {
  it("lists a counter payment inside the window, and marking it given back clears it", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("counter");
    const outcome = await refundCancelledSeat(db, {
      shopId,
      bookingId,
      by: "diver",
      now: insideWindow,
    });
    expect(outcome).toEqual({ status: "manual", reason: "not_stripe" });
    expect(await owed(shopId)).toMatchObject([
      {
        bookingId,
        diverName: "Ana Owed",
        amountCents: PRICE,
        byCard: false,
        reason: "counter_payment",
        cancelledBy: "diver",
      },
    ]);

    const [staff] = await listStaff(db, shopId);
    if (!staff) throw new Error("demo staff missing");
    const personId = staff.person.id;
    expect(
      await markOwedCancellationReturned(db, { shopId, bookingId, personId, note: "Given back" }),
    ).toBe("returned");
    expect(await getBookingPayment(db, shopId, bookingId)).toMatchObject({
      status: "refunded",
      amountCents: 0,
      handHeldCents: 0,
    });
    expect(await owed(shopId)).toEqual([]);
  });

  it("lists the seat from the cancel itself, before any refund is tried", async () => {
    const { shopId, bookingId } = await cancelledSeat("card");
    expect(await owed(shopId)).toMatchObject([
      { bookingId, byCard: true, reason: "refund_failed", cancelledBy: "diver" },
    ]);
  });

  it("lists a removal the refund step never followed as the shop's, and as a decision with no window", async () => {
    const { shopId, bookingId } = await cancelledSeat("counter", null, "shop");
    expect(await owed(shopId)).toMatchObject([
      { bookingId, reason: "no_policy", cancelledBy: "shop" },
    ]);
  });

  it("does not list a forfeit the refund step never followed", async () => {
    const { db, shopId, bookingId, pastDeadline } = await cancelledSeat("counter");
    await restoreBooking(db, shopId, bookingId);
    await cancelBooking(db, shopId, bookingId, { now: pastDeadline });
    expect(await owed(shopId)).toEqual([]);
  });

  it("keeps who cancelled and when, and says the newest reason", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("counter");
    const [{ since }] = await owed(shopId);
    await refundCancelledSeat(db, { shopId, bookingId, by: "shop", now: insideWindow });
    expect(await owed(shopId)).toMatchObject([
      { bookingId, reason: "counter_payment", cancelledBy: "diver", since },
    ]);
  });

  it("leaves no mark once the refund went through", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("card");
    expect(
      await refundCancelledSeat(
        db,
        { shopId, bookingId, by: "diver", now: insideWindow },
        checkout({ status: "refunded", refundId: "re_done" }),
      ),
    ).toMatchObject({ status: "refunded" });
    const [seat] = await db
      .select({ at: bookings.cancellationRefundOwedAt })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    expect(seat).toEqual({ at: null });
  });

  it("lists a paid cancel on a trip with no window as a decision, not money owed", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("counter", null);
    expect(
      await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: insideWindow }),
    ).toEqual({
      status: "no_policy",
    });
    expect(await owed(shopId)).toMatchObject([
      { bookingId, reason: "no_policy", cancelledBy: "diver" },
    ]);
  });

  it("does not list a seat forfeited past the window", async () => {
    const { db, shopId, bookingId, pastDeadline } = await cancelledSeat("counter");
    await restoreBooking(db, shopId, bookingId);
    await cancelBooking(db, shopId, bookingId, { now: pastDeadline });
    expect(
      await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: pastDeadline }),
    ).toEqual({
      status: "forfeit",
    });
    expect(await owed(shopId)).toEqual([]);
  });

  it("forgets the money an undone removal left owed, so a later forfeit is not listed", async () => {
    const { db, shopId, bookingId, insideWindow, pastDeadline } = await cancelledSeat("counter");
    await refundCancelledSeat(db, { shopId, bookingId, by: "shop", now: insideWindow });
    expect(await owed(shopId)).toMatchObject([{ bookingId, reason: "counter_payment" }]);

    // The removal was a slip: the seat goes back, and nothing is owed on a seat that sails.
    expect(await restoreBooking(db, shopId, bookingId)).toBe("restored");
    await cancelBooking(db, shopId, bookingId, { now: pastDeadline });
    expect(
      await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: pastDeadline }),
    ).toEqual({ status: "forfeit" });
    expect(await owed(shopId)).toEqual([]);
  });

  it("forgets it when the diver books the same seat again", async () => {
    const { db, shopId, bookingId, insideWindow, pastDeadline } = await cancelledSeat("counter");
    await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: insideWindow });
    const [{ tripId }] = await owed(shopId);
    const again = await createBookingParty(db, [
      { actor: "staff", shopId, tripId, fullName: "Ana Owed", email: "ana@example.com" },
    ]);
    expect(again.ok && again.bookings[0].bookingId).toBe(bookingId);
    await cancelBooking(db, shopId, bookingId, { now: pastDeadline });
    expect(
      await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: pastDeadline }),
    ).toEqual({ status: "forfeit" });
    expect(await owed(shopId)).toEqual([]);
  });

  it("lists a card refund Stripe refused, and a later card refund clears it", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("card");
    const outcome = await refundCancelledSeat(
      db,
      { shopId, bookingId, by: "diver", now: insideWindow },
      checkout({ status: "failed" }),
    );
    expect(outcome).toEqual({ status: "failed" });
    expect(await owed(shopId)).toMatchObject([
      { bookingId, byCard: true, reason: "refund_failed", cancelledBy: "diver" },
    ]);

    const retry = await refundOwedCancellationByCard(
      db,
      { shopId, bookingId },
      checkout({ status: "refunded", refundId: "re_retry" }),
    );
    expect(retry.status).toBe("refunded");
    expect((await getBookingPayment(db, shopId, bookingId))?.status).toBe("refunded");
    expect(await owed(shopId)).toEqual([]);
  });

  it("refunds nothing from a stale list once the seat is back on the boat", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("card");
    await refundCancelledSeat(
      db,
      { shopId, bookingId, by: "diver", now: insideWindow },
      checkout({ status: "failed" }),
    );
    expect(await owed(shopId)).toHaveLength(1);
    // A second tab still shows the row; meanwhile the removal was undone.
    expect(await restoreBooking(db, shopId, bookingId)).toBe("restored");

    const byCard = await refundOwedCancellationByCard(
      db,
      { shopId, bookingId },
      checkout({ status: "refunded", refundId: "re_stale" }),
    );
    expect(byCard).toEqual({ status: "not_owed" });
    const [staff] = await listStaff(db, shopId);
    if (!staff) throw new Error("demo staff missing");
    expect(
      await markOwedCancellationReturned(db, {
        shopId,
        bookingId,
        personId: staff.person.id,
        note: "Given back",
      }),
    ).toBe("nothing_held");
    expect(await getBookingPayment(db, shopId, bookingId)).toMatchObject({
      status: "paid",
      amountCents: PRICE,
    });
  });

  it("drops the seat from the list when the shop keeps the money, payment untouched", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("counter");
    await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: insideWindow });
    await clearCancellationRefundOwed(db, { shopId, bookingId });
    expect(await owed(shopId)).toEqual([]);
    expect((await getBookingPayment(db, shopId, bookingId))?.status).toBe("paid");
  });

  it("touches nothing for another shop", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("counter");
    await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: insideWindow });
    const otherShopId = crypto.randomUUID();
    expect(await clearCancellationRefundOwed(db, { shopId: otherShopId, bookingId })).toBe(false);
    expect(await owed(shopId)).toHaveLength(1);
  });
});

describe("a cancelled seat's card refund that Stripe reports failed days later", () => {
  async function refundedThenFailed(by: "diver" | "shop" = "diver") {
    const seat = await cancelledSeat("card");
    const { db, shopId, bookingId, insideWindow } = seat;
    const outcome = await refundCancelledSeat(
      db,
      { shopId, bookingId, by, now: insideWindow },
      checkout({ status: "refunded", refundId: "re_late" }),
    );
    expect(outcome.status).toBe("refunded");
    expect(await owed(shopId)).toEqual([]);
    return seat;
  }

  const stripeSaysItFailed = async () => {
    const outcome = await recordStripeRefundFailure(
      ctx.db,
      {
        stripeAccountId: "acct_owed",
        paymentIntentId: "pi_owed",
        refund: {
          id: "re_late",
          amountCents: PRICE,
          currency: "usd",
          status: "failed",
          failureReason: "expired_or_canceled_card",
        },
        occurredAt: nowDate(),
      },
      { findSource: async () => ({ status: "checkout_session", stripeSessionId: "cs_owed" }) },
    );
    return outcome.status;
  };

  it("lists the seat as owed, and a new card refund clears it", async () => {
    const { db, shopId, bookingId } = await refundedThenFailed();
    expect(await stripeSaysItFailed()).toBe("reversed");
    expect(await owed(shopId)).toMatchObject([
      {
        bookingId,
        amountCents: PRICE,
        byCard: true,
        reason: "refund_failed",
        cancelledBy: "diver",
      },
    ]);

    const again = await refundOwedCancellationByCard(
      db,
      { shopId, bookingId },
      checkout({ status: "refunded", refundId: "re_again" }),
    );
    expect(again.status).toBe("refunded");
    expect(await owed(shopId)).toEqual([]);
    expect(await stripeSaysItFailed()).toBe("already_recorded");
    expect(await owed(shopId)).toEqual([]);
  });

  it("says the shop cancelled when staff took the diver off", async () => {
    const { db, shopId, bookingId } = await refundedThenFailed("shop");
    const [staff] = await listStaff(db, shopId);
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!staff || !seat) throw new Error("demo staff or seat missing");
    await db.transaction((tx) =>
      recordSeatChange(tx, {
        shopId,
        tripId: seat.tripId,
        bookingId,
        actorPersonId: staff.person.id,
        code: "booking_removed",
      }),
    );
    await stripeSaysItFailed();
    expect(await owed(shopId)).toMatchObject([{ bookingId, cancelledBy: "shop" }]);
  });

  it("pays nothing toward a seat that is back on the boat, and stays listed as owed", async () => {
    const { db, shopId, bookingId } = await refundedThenFailed();
    expect(await restoreBooking(db, shopId, bookingId)).toBe("restored");
    expect(await stripeSaysItFailed()).toBe("reversed");
    expect(await getBookingPayment(db, shopId, bookingId)).toMatchObject({
      status: "refunded",
      amountCents: 0,
    });
    expect(await listUnfinished(db, shopId, "failed_refund")).toMatchObject([
      { amountCents: PRICE },
    ]);
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(seat?.cancellationRefundOwedReason).toBeNull();
  });
});
