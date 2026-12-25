import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBookingParty } from "@/db/bookings/bookings";
import { askAnytime } from "@/db/bookings/interest-anytime";
import type { AppDb } from "@/db/client";
import { listUnfinished, type UnfinishedOptions } from "@/db/platform/unfinished";
import { bookingPaymentEvents, tripsWithDeleted } from "@/db/schema";
import { editTrip, getTripRoster, setTripStatus } from "@/db/trips/trips";
import { reinstateTrip } from "@/db/trips/trips-minimum";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { grantTripCredit, redeemTripCredit } from "@/features/money/trip-credit";
import { getActiveTripPromoByCode } from "@/features/money/trip-promos";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { sendDeal } from "@/test/deal";
import { fakePromotions } from "@/test/fakes";
import { openMoneyWorld } from "@/test/seat-money-world";
import { setBookingPayment } from "@/test/seat-payment";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "./checkouts";
import { getBookingPayment, listBookingPaymentEvents, setSeatSource } from "./payments";
import {
  queueBookingRefundOnShopCancellation,
  refundBookingOnCancellation,
  refundBookingOnShopCancellation,
  refundBookingsForShopCancelledTrip,
  shopCancellationPaymentStory,
} from "./refunds";
import { fakeCheckout, REEF_PRICE_CENTS, type RefundCall } from "./refunds.test-support";
import { createShopPromoCode } from "./shop-promos";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

const ctx = fileScopedShopContext();

async function paidBookingContext(
  windowHours: number | null = 48,
  options: {
    gearCents?: number;
    settledTotalCents?: number;
    discountPercent?: number;
    tripDiscountPercent?: number;
  } = {},
) {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  await editTrip(db, shop.id, reef.id, {
    title: reef.title,
    startsAt: reef.startsAt,
    endsAt: reef.endsAt,
    capacity: reef.capacity,
    plannedDives: reef.plannedDives,
    priceCents: REEF_PRICE_CENTS,
    cancellationWindowHours: windowHours,
  });
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Pat Party",
      email: "pat@example.com",
    },
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Sam Second",
      email: "sam@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`party booking failed: ${party.reason}`);
  const bookingIds = party.bookings.map((booking) => booking.bookingId);
  const bookingId = bookingIds[0];

  const promo = options.discountPercent
    ? await createShopPromoCode(
        db,
        {
          shopId: shop.id,
          code: "party20",
          discountPercent: options.discountPercent,
          scope: "all",
        },
        fakePromotions(),
      )
    : null;
  if (promo && !promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);
  const shopPromo = promo?.ok ? promo.promo : null;

  let tripPromo: Awaited<ReturnType<typeof getActiveTripPromoByCode>> = null;
  if (options.tripDiscountPercent) {
    await askAnytime(db, {
      shopId: shop.id,
      fullName: "Nora Quinn",
      email: "nora@example.com",
      declaration: { level: "open_water" as const, noCertification: false, nitrox: false },
    });
    const discountPercent = options.tripDiscountPercent;
    const blast = await sendDeal(
      db,
      { shopId: shop.id, shopSlug: "blue-mantis", tripId: reef.id, discountPercent },
      fakePromotions(),
    );
    if (!blast.ok) throw new Error(`last-minute blast failed: ${blast.reason}`);
    tripPromo = await getActiveTripPromoByCode(db, {
      shopId: shop.id,
      tripId: reef.id,
      code: blast.code,
    });
    if (!tripPromo) throw new Error("last-minute code did not resolve");
  }

  const start = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: reef.id,
      bookingIds,
      customerEmail: "pat@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
      gearLines: options.gearCents
        ? [{ bookingId, description: "Rental gear — Pat", amountCents: options.gearCents }]
        : undefined,
      promotionCode:
        tripPromo?.stripePromotionCodeId ?? shopPromo?.stripePromotionCodeId ?? undefined,
      tripPromo: tripPromo
        ? { id: tripPromo.id, code: tripPromo.code, discountPercent: tripPromo.discountPercent }
        : undefined,
      shopPromo: shopPromo
        ? { id: shopPromo.id, code: shopPromo.code, discountPercent: shopPromo.discountPercent }
        : undefined,
    },
    fakeCheckout({ status: "refunded", refundId: "re_seed" }),
  );
  if (!start.ok) throw new Error("checkout start failed");
  await markCheckoutPaidBySessionId(db, {
    stripeSessionId: start.checkout.stripeSessionId,
    settledTotalCents: options.settledTotalCents ?? null,
  });

  const askedCents = REEF_PRICE_CENTS * 2 + (options.gearCents ?? 0);
  const appliedPercent = options.tripDiscountPercent ?? options.discountPercent ?? 0;
  const capturedCents =
    options.settledTotalCents ?? askedCents - Math.ceil((askedCents * appliedPercent) / 100);

  const insideWindow = new Date(reef.startsAt.getTime() - 72 * 60 * 60 * 1000);
  const pastDeadline = new Date(reef.startsAt.getTime() - 1 * 60 * 60 * 1000);
  return { db, shop, reef, bookingId, bookingIds, capturedCents, insideWindow, pastDeadline };
}

describe("a diver the shop removes past the deadline (H-20261224-late-removal-refund)", () => {
  it("sends the whole card payment back when staff choose to refund", async () => {
    const { db, shop, bookingId, capturedCents, pastDeadline } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: pastDeadline, afterDeadline: "refund" },
      fakeCheckout({ status: "refunded", refundId: "re_late" }, [], capturedCents),
    );
    expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("refunded");
  });

  it("moves no money when staff choose to keep it", async () => {
    const { db, shop, bookingId, capturedCents, pastDeadline } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: pastDeadline, afterDeadline: "keep" },
      fakeCheckout({ status: "refunded" }, [], capturedCents),
    );
    expect(outcome).toEqual({ status: "forfeit" });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("still refunds inside the window whatever a stale form says", async () => {
    const { db, shop, bookingId, capturedCents, insideWindow } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow, afterDeadline: "keep" },
      fakeCheckout({ status: "refunded", refundId: "re_in" }, [], capturedCents),
    );
    expect(outcome.status).toBe("refunded");
  });
});

/**
 * The shop-cancelled arm (ADR 20260813-shop-cancellation-refunds-itself). The
 * tests that matter are the ones whose answer differs from the sibling above:
 * past the deadline and with no stated window at all, this arm still refunds,
 * because neither concept is about a trip the shop took away.
 */
describe("refundBookingOnShopCancellation", () => {
  it("refunds past the deadline, where a diver-initiated cancel would forfeit", async () => {
    const { db, shop, bookingId, capturedCents, pastDeadline } = await paidBookingContext(48);
    // Same booking, same instant, both arms — the contrast *is* the decision.
    const forfeited = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: pastDeadline },
      fakeCheckout({ status: "refunded" }, [], capturedCents),
    );
    expect(forfeited).toEqual({ status: "forfeit" });

    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "refunded", refundId: "re_shop" }, [], capturedCents),
    );
    expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    const payment = await getBookingPayment(db, shop.id, bookingId);
    expect(payment?.status).toBe("refunded");
    expect(payment?.amountCents).toBe(0);
    expect(payment?.providerRef).toBe("re_shop");
  });

  it("refunds a trip that states no cancellation window at all", async () => {
    const { db, shop, bookingId, capturedCents } = await paidBookingContext(null);
    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "refunded", refundId: "re_nopolicy" }, [], capturedCents),
    );
    expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("refunded");
  });

  it("records the shop's own operation code on the trail, not the diver-cancel one", async () => {
    const { db, shop, bookingId, capturedCents } = await paidBookingContext(48);
    await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "refunded", refundId: "re_trail" }, [], capturedCents),
    );
    // Newest first.
    const trail = await listBookingPaymentEvents(db, shop.id, bookingId);
    expect(trail[0]?.operation).toBe("shop_cancellation_refund");
    expect(trail.some((event) => event.operation === "cancellation_refund")).toBe(false);
  });

  it("still owes a part-refunded seat the rest of its money", async () => {
    // The regression: `partly_refunded` was added to the boarding gate and the
    // revenue sums but not to this predicate, so a seat holding real money
    // answered `unpaid` — and `shopCancellationPaymentStory` turned that into
    // "none", telling a diver who had paid $180 and been handed $30 back that
    // they were never charged, while the other $150 stayed with the shop
    const { db, shop, bookingId, capturedCents } = await paidBookingContext(48);
    const heldCents = REEF_PRICE_CENTS - 3_000;
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "partly_refunded",
      currency: "usd",
      amountCents: heldCents,
      provider: "stripe",
      providerRef: "re_goodwill",
    });

    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "refunded", refundId: "re_rest" }, [], capturedCents),
    );

    // What comes back is what the seat still holds, never the original fare.
    expect(outcome).toEqual({ status: "refunded", amountCents: heldCents });
    expect(shopCancellationPaymentStory(outcome)).not.toBe("none");
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("refunded");
  });

  it("hands a counter (non-Stripe) payment to staff and leaves the money where it is", async () => {
    const { db, shop, bookingId } = await paidBookingContext(48);
    await setBookingPayment(db, { shopId: shop.id, bookingId, status: "unpaid", currency: "usd" });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: REEF_PRICE_CENTS,
      note: "cash at counter",
    });
    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "manual", reason: "not_stripe" });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("hands a card payment topped up in cash to staff and never asks Stripe for it", async () => {
    const { db, shop, bookingId } = await paidBookingContext(48);
    const byCard = await getBookingPayment(db, shop.id, bookingId);
    await setSeatSource(db, {
      source: { from: "hand", holds: 2_000 },
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      method: "cash",
      provider: byCard?.provider,
      providerRef: byCard?.providerRef,
    });
    const calls: RefundCall[] = [];
    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "refunded" }, calls),
    );
    expect(outcome).toEqual({ status: "manual", reason: "not_stripe" });
    expect(calls).toEqual([]);
  });

  it("leaves the payment paid when Stripe refuses, so staff see it as owed", async () => {
    const { db, shop, bookingId } = await paidBookingContext(48);
    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "failed" }),
    );
    expect(outcome).toEqual({ status: "failed" });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("moves no money the second time — what makes a resumed cascade safe", async () => {
    const { db, shop, bookingId, capturedCents } = await paidBookingContext(48);
    const calls: RefundCall[] = [];
    const checkout = fakeCheckout(
      { status: "refunded", refundId: "re_once" },
      calls,
      capturedCents,
    );
    await refundBookingOnShopCancellation(db, { shopId: shop.id, bookingId }, checkout);
    const again = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      checkout,
    );
    // `already_refunded`, never `unpaid` — a resumed cascade reads this to pick
    // the diver's money story, and "unpaid" would mail somebody who paid and
    // was refunded to say they were never charged.
    expect(again).toEqual({ status: "already_refunded" });
    expect(shopCancellationPaymentStory(again)).toBe("refunded");
    expect(calls).toHaveLength(1);
  });

  it("is tenant-scoped: another shop cannot refund this booking", async () => {
    const { db, bookingId } = await paidBookingContext(48);
    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: crypto.randomUUID(), bookingId },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "failed" });
  });
});

describe("refundBookingsForShopCancelledTrip", () => {
  it("refunds every active seat on the departure, not just the reachable ones", async () => {
    const { db, shop, reef, bookingIds, capturedCents } = await paidBookingContext(48);
    // The demo trip is already carrying seeded seats beside this party's two;
    // every one of them is a diver the shop just cancelled on, so the count to
    // match is the roster's, not the party's.
    const roster = await getTripRoster(db, shop.id, reef.id);
    const outcomes = await refundBookingsForShopCancelledTrip(
      db,
      { shopId: shop.id, tripId: reef.id },
      fakeCheckout({ status: "refunded", refundId: "re_all" }, [], capturedCents),
    );
    expect(outcomes.size).toBe(roster.length);
    for (const bookingId of bookingIds) {
      expect(outcomes.get(bookingId)).toEqual({
        status: "refunded",
        amountCents: REEF_PRICE_CENTS,
      });
      expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("refunded");
    }
  });
});

/**
 * The residue this cascade leaves behind when a refund cannot land — the money
 * a shop owes and, before this reader, had no screen anywhere that said so
 * (ADR 20260813-shop-cancellation-refunds-itself).
 */
describe("owed shop-cancellation refunds", () => {
  /** A paid party on a departure the shop then called off, with no refund run. */
  async function cancelledDepartureContext() {
    const context = await paidBookingContext(48);
    await setTripStatus(context.db, {
      shopId: context.shop.id,
      tripId: context.reef.id,
      status: "cancelled",
    });
    return context;
  }

  /**
   * The owed booking ids.
   *
   * Membership, never an exact list: the demo reef trip is already carrying
   * seeded paid seats beside this party's two, and every one of them is money
   * the shop genuinely owes once the departure is cancelled — the same reason
   * `refundBookingsForShopCancelledTrip`'s test counts the roster rather than
   * the party. Asserting the whole list would be asserting the seed.
   */
  async function owedIds(db: AppDb, shopId: string, options?: UnfinishedOptions) {
    const owed = await listUnfinished(db, shopId, "shop_cancellation_refund", options);
    return owed.map((row) => row.bookingId);
  }

  it("lists a seat still holding its money on a departure the shop canceled", async () => {
    const { db, shop, bookingIds } = await cancelledDepartureContext();

    const owed = await listUnfinished(db, shop.id, "shop_cancellation_refund");

    expect(owed.map((row) => row.bookingId)).toEqual(expect.arrayContaining(bookingIds));
    const party = owed.find((row) => row.bookingId === bookingIds[0]);
    expect(party).toMatchObject({ depositOnly: false, amountCents: REEF_PRICE_CENTS });
    expect(party?.diverName).toMatch(/Pat Party|Sam Second/);
    expect(party?.tripTitle).toContain("Two-Tank Reef");
  });

  it("lists a part-refunded seat, which still holds the rest of its money", async () => {
    // Same omission as the predicate above, one layer out: a seat invisible
    // here reaches neither the Orders-index owed panel nor Today's "now" row,
    // so nobody is ever told the shop still owes it.
    const { db, shop, bookingIds } = await cancelledDepartureContext();
    const heldCents = REEF_PRICE_CENTS - 3_000;
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: bookingIds[0],
      status: "partly_refunded",
      currency: "usd",
      amountCents: heldCents,
      provider: "stripe",
      providerRef: "re_goodwill",
    });

    const owed = await listUnfinished(db, shop.id, "shop_cancellation_refund");

    expect(owed.map((row) => row.bookingId)).toContain(bookingIds[0]);
    expect(owed.find((row) => row.bookingId === bookingIds[0])).toMatchObject({
      amountCents: heldCents,
    });
  });

  it("drops a seat the moment its money actually goes back", async () => {
    // The obvious way to get this reader wrong: a refunded seat still sits on a
    // cancelled trip, and only its payment status tells the two apart.
    const { db, shop, bookingIds, capturedCents } = await cancelledDepartureContext();
    await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId: bookingIds[0] },
      fakeCheckout({ status: "refunded", refundId: "re_owed" }, [], capturedCents),
    );

    const owed = await owedIds(db, shop.id);

    expect(owed).not.toContain(bookingIds[0]);
    expect(owed).toContain(bookingIds[1]);
  });

  it("never claims a forfeited seat is owed money", async () => {
    // A diver who cancelled inside no window forfeited their fare and still
    // reads `paid`. The shop does not owe them anything just because the
    // departure was later called off — and `refundBookingsForShopCancelledTrip`
    // skips them for the same reason, so this reader must agree with it.
    const { db, shop, bookingIds } = await cancelledDepartureContext();
    await cancelBooking(db, shop.id, bookingIds[0]);

    const owed = await owedIds(db, shop.id);

    expect(owed).not.toContain(bookingIds[0]);
    expect(owed).toContain(bookingIds[1]);
  });

  it("says nothing about a departure that is still sailing", async () => {
    // Paid seats on a scheduled trip are just paid seats.
    const { db, shop } = await paidBookingContext(48);
    expect(await listUnfinished(db, shop.id, "shop_cancellation_refund")).toEqual([]);
  });

  it("holds back a departure the shop only just canceled, for Today's sake", async () => {
    // The panel shows everything; Today waits a day, so a trip called off
    // minutes before the sweep does not land in the queue the same breath.
    //
    // Backdates the **trip**, not the payment rows. Staleness is a property of
    // the cancellation, which is one act on one departure -- so every seat on it
    // becomes owed at the same instant, and the two seats below move together by
    // design. Bounding on `booking_payments.updated_at`,
    // i.e. when each diver happened to pay, would let two seats on one cancelled
    // trip disagree about whether the shop owed them yet.
    const { db, shop, bookingIds, reef } = await cancelledDepartureContext();
    await db
      .update(tripsWithDeleted)
      .set({ cancelledAt: new Date(nowMs()) })
      .where(eq(tripsWithDeleted.id, reef.id));

    expect(await owedIds(db, shop.id, { olderThan: new Date(nowMs() - DAY_MS) })).not.toContain(
      bookingIds[0],
    );
    // Unbounded, the panel still shows it.
    expect(await owedIds(db, shop.id)).toContain(bookingIds[0]);

    await db
      .update(tripsWithDeleted)
      .set({ cancelledAt: new Date(nowMs() - 2 * DAY_MS) })
      .where(eq(tripsWithDeleted.id, reef.id));

    const stale = await owedIds(db, shop.id, { olderThan: new Date(nowMs() - DAY_MS) });
    expect(stale).toEqual(expect.arrayContaining(bookingIds));
  });

  it("ages a walk-in's cash from the blow-out, not from when they paid", async () => {
    // The case the old payment-stamp bound got backwards. Somebody pays on the
    // morning of a dive that is called off that afternoon: the freshest and
    // most-likely-to-be-asked-about money on the list. Bounding on the payment
    // held it back until the next day; bounding on the cancellation shows it as
    // soon as the cancellation itself is old enough.
    const { db, shop, bookingIds, reef } = await cancelledDepartureContext();
    await db
      .update(bookingPaymentEvents)
      .set({ occurredAt: new Date(nowMs()) })
      .where(eq(bookingPaymentEvents.bookingId, bookingIds[0]));
    await db
      .update(tripsWithDeleted)
      .set({ cancelledAt: new Date(nowMs() - 2 * DAY_MS) })
      .where(eq(tripsWithDeleted.id, reef.id));

    expect(await owedIds(db, shop.id, { olderThan: new Date(nowMs() - DAY_MS) })).toContain(
      bookingIds[0],
    );
  });

  it("clears the stamp when a canceled departure is put back on the board", async () => {
    // A stale date on a sailing trip would tell the queue it was owed since then.
    const { db, shop, reef } = await cancelledDepartureContext();
    const restored = await reinstateTrip(db, {
      shopId: shop.id,
      tripId: reef.id,
      actorPersonId: null,
    });
    expect(restored.ok && restored.trip.cancelledAt).toBeNull();
    expect(await listUnfinished(db, shop.id, "shop_cancellation_refund")).toEqual([]);
  });

  it("is bounded, so one bad weekend cannot render an unbounded list", async () => {
    const { db, shop } = await cancelledDepartureContext();
    expect(await owedIds(db, shop.id, { limit: 1 })).toHaveLength(1);
  });
});

describe("queueBookingRefundOnShopCancellation", () => {
  it("gives a package seat its dives back", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "covers the seat" });
    const seat = { shopId: world.shopId, bookingId: world.seatIds.ana };
    await setTripStatus(ctx.db, { ...world, status: "cancelled" });
    expect(await queueBookingRefundOnShopCancellation(ctx.db, seat)).toEqual({
      status: "dive_returned",
    });
    expect((await world.books(ctx.db)).seats.ana).toMatchObject({
      divesSpent: 0,
      status: "unpaid",
    });
  });

  it("leaves the trip credit on a seat nobody called off", async () => {
    const { shop, booking, grant, redeem } = await tripCreditTestFixture(ctx.db);
    await grantTripCredit(ctx.db, grant);
    await redeemTripCredit(ctx.db, redeem);
    await queueBookingRefundOnShopCancellation(ctx.db, { shopId: shop.id, bookingId: booking.id });
    expect(await getBookingPayment(ctx.db, shop.id, booking.id)).toMatchObject({
      status: "paid",
      provider: "trip_credit",
    });
  });
});
