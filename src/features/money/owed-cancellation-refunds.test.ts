import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBookingParty, restoreBooking } from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { recordSeatChange } from "@/db/platform/operations";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookings } from "@/db/schema";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  clearCancellationRefundOwed,
  markOwedCancellationReturned,
  refundCancelledSeat,
  refundOwedCancellationByCard,
} from "./owed-cancellation-refunds";
import { cancelledSeat, checkout } from "./owed-seat.test-support";
import { recordStripeRefundFailure } from "./refund-failures";

const ctx = fileScopedShopContext();
const PRICE = 15_000;

async function owed(shopId: string) {
  return listUnfinished(ctx.db, shopId, "owed_cancellation_refund");
}

describe("money a diver's own cancel left owed", () => {
  it("lists a counter payment inside the window, and marking it given back clears it", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "counter");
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
    const { shopId, bookingId } = await cancelledSeat(ctx, "card");
    expect(await owed(shopId)).toMatchObject([
      { bookingId, byCard: true, reason: "refund_failed", cancelledBy: "diver" },
    ]);
  });

  it("lists a removal the refund step never followed as the shop's, and as a decision with no window", async () => {
    const { shopId, bookingId } = await cancelledSeat(ctx, "counter", null, "shop");
    expect(await owed(shopId)).toMatchObject([
      { bookingId, reason: "no_policy", cancelledBy: "shop" },
    ]);
  });

  it("does not list a forfeit the refund step never followed", async () => {
    const { db, shopId, bookingId, pastDeadline } = await cancelledSeat(ctx, "counter");
    await restoreBooking(db, shopId, bookingId);
    await cancelBooking(db, shopId, bookingId, { now: pastDeadline });
    expect(await owed(shopId)).toEqual([]);
  });

  it("keeps who cancelled and when, and says the newest reason", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "counter");
    const [{ since }] = await owed(shopId);
    await refundCancelledSeat(db, { shopId, bookingId, by: "shop", now: insideWindow });
    expect(await owed(shopId)).toMatchObject([
      { bookingId, reason: "counter_payment", cancelledBy: "diver", since },
    ]);
  });

  it("leaves no mark once the refund went through", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "card");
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
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "counter", null);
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
    const { db, shopId, bookingId, pastDeadline } = await cancelledSeat(ctx, "counter");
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
    const { db, shopId, bookingId, insideWindow, pastDeadline } = await cancelledSeat(
      ctx,
      "counter",
    );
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
    const { db, shopId, bookingId, insideWindow, pastDeadline } = await cancelledSeat(
      ctx,
      "counter",
    );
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
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "card");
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
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "card");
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
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "counter");
    await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: insideWindow });
    await clearCancellationRefundOwed(db, { shopId, bookingId });
    expect(await owed(shopId)).toEqual([]);
    expect((await getBookingPayment(db, shopId, bookingId))?.status).toBe("paid");
  });

  it("touches nothing for another shop", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat(ctx, "counter");
    await refundCancelledSeat(db, { shopId, bookingId, by: "diver", now: insideWindow });
    const otherShopId = crypto.randomUUID();
    expect(await clearCancellationRefundOwed(db, { shopId: otherShopId, bookingId })).toBe(false);
    expect(await owed(shopId)).toHaveLength(1);
  });
});

describe("a cancelled seat's card refund that Stripe reports failed days later", () => {
  async function refundedThenFailed(by: "diver" | "shop" = "diver") {
    const seat = await cancelledSeat(ctx, "card");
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
