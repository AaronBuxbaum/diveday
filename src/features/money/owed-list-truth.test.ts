import { describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBookingParty,
  restoreBooking,
  selfCancelBooking,
} from "@/db/bookings/bookings";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { listUnfinished } from "@/db/platform/unfinished";
import { editTrip } from "@/db/trips/trips";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { CheckoutProvider, RefundCheckoutResult } from "@/lib/money/payments/checkout";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import {
  markCancellationRefundOwed,
  markOwedCancellationReturned,
  refundCancelledSeat,
} from "./owed-cancellation-refunds";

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

describe("what the owed list says between the cancel and the refund", () => {
  it("says a counter-paid seat was paid at the counter, not that a card refund failed", async () => {
    const { shopId, bookingId } = await cancelledSeat("counter");
    expect(await owed(shopId)).toMatchObject([
      { bookingId, byCard: false, reason: "counter_payment" },
    ]);
  });

  for (const by of ["diver", "shop"] as const) {
    it(`lists nothing and takes no hand return while the card refund is at Stripe (${by} cancelled)`, async () => {
      const { db, shopId, bookingId, insideWindow } = await cancelledSeat("card", 48, by);
      const personId = (await listStaff(db, shopId))[0]?.person.id ?? "";
      expect(await owed(shopId)).toMatchObject([{ bookingId, byCard: true }]);
      const during: unknown[] = [];
      const outcome = await refundCancelledSeat(
        db,
        { shopId, bookingId, by, now: insideWindow },
        {
          ...checkout({ status: "refunded", refundId: "re_ok" }),
          refundCheckoutSession: async () => {
            during.push(await owed(shopId));
            during.push(
              await markOwedCancellationReturned(db, {
                shopId,
                bookingId,
                personId,
                note: "Given back by hand",
              }),
            );
            return { status: "refunded", refundId: "re_ok" };
          },
        },
      );
      expect(during).toEqual([[], "in_progress"]);
      expect(outcome).toMatchObject({ status: "refunded" });
      expect(await owed(shopId)).toEqual([]);
    });
  }

  it("lists the seat again once Stripe says no, and takes the hand return", async () => {
    const { db, shopId, bookingId, insideWindow } = await cancelledSeat("card");
    await refundCancelledSeat(
      db,
      { shopId, bookingId, by: "diver", now: insideWindow },
      checkout({ status: "failed" }),
    );
    expect(await owed(shopId)).toMatchObject([{ bookingId, reason: "refund_failed" }]);
    expect(
      await markOwedCancellationReturned(db, {
        shopId,
        bookingId,
        personId: (await listStaff(db, shopId))[0]?.person.id ?? "",
        note: "Given back by hand",
      }),
    ).toBe("returned");
    expect(await owed(shopId)).toEqual([]);
  });

  it("drops an older mark when a later cancel forfeits the money", async () => {
    const { db, shopId, bookingId, pastDeadline } = await cancelledSeat("card");
    expect(await restoreBooking(db, shopId, bookingId)).toBe("restored");
    await markCancellationRefundOwed(db, {
      shopId,
      bookingId,
      reason: "refund_failed",
      by: "shop",
    });
    await selfCancelBooking(db, { shopId, bookingId, now: pastDeadline });
    expect(await owed(shopId)).toEqual([]);
  });
});
