import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBookingParty } from "@/db/bookings/bookings";
import { askAnytime } from "@/db/bookings/interest-anytime";
import { listUnfinished } from "@/db/platform/unfinished";
import { paymentOperationIntents } from "@/db/schema";
import { editTrip } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { getActiveTripPromoByCode } from "@/features/money/trip-promos";
import { dbNowPlus, fileScopedShopContext } from "@/test/db";
import { sendDeal } from "@/test/deal";
import { fakePromotions } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "./checkouts";
import { startPaymentOperation } from "./payment-operations";
import { getBookingPayment, setSeatSource } from "./payments";
import {
  refundBookingOnCancellation,
  refundBookingOnShopCancellation,
  shopCancellationPaymentStory,
} from "./refunds";
import { fakeCheckout, REEF_PRICE_CENTS, type RefundCall } from "./refunds.test-support";
import { createShopPromoCode } from "./shop-promos";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

/**
 * A connected shop with a priced reef trip, a *party of two* paid in full
 * through one Stripe checkout (so both seats share a payment intent, the
 * condition PAY-C1 lives in), and a stated cancellation window. `windowHours`
 * null states no window. `gearCents` prices rental gear for the first diver
 * only; `settledTotalCents` stands in for Stripe's own `amount_total` on the
 * completion, so a discounted checkout can be exercised end to end;
 * `discountPercent` mints a real shop-wide code and spends it on the checkout,
 * which is the case where a discount applies but no `amount_total` arrives;
 * `tripDiscountPercent` does the same with a *trip-scoped* last-minute deal,
 * sent through the real blast so the code the party spends is the one a diver
 * would actually have been emailed.
 *
 * Returns `capturedCents`: what Stripe genuinely took for this session,
 * whatever DiveDay recorded per booking. Hand it to `fakeCheckout` so refunds
 * are bounded the way the real payment intent bounds them.
 */
async function paidBookingContext(
  windowHours: number | null = 48,
  options: {
    gearCents?: number;
    settledTotalCents?: number;
    discountPercent?: number;
    tripDiscountPercent?: number;
    secondCancelledBeforeSettling?: boolean;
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

  // A trip-scoped last-minute deal, minted the way a shop really mints one: someone
  // on the last-minute list, a real offer, then the diver typing the code back in
  // and `getActiveTripPromoByCode` resolving it — the path that leaves both
  // shop-promo columns null on the checkout.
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
  const secondId = bookingIds[1];
  if (options.secondCancelledBeforeSettling && secondId)
    expect((await cancelBooking(db, shop.id, secondId)).ok).toBe(true);
  await markCheckoutPaidBySessionId(db, {
    stripeSessionId: start.checkout.stripeSessionId,
    settledTotalCents: options.settledTotalCents ?? null,
  });

  // What Stripe really took: its reported total when there is one, otherwise
  // the asked total less whatever the applied code discounted.
  const askedCents = REEF_PRICE_CENTS * 2 + (options.gearCents ?? 0);
  const appliedPercent = options.tripDiscountPercent ?? options.discountPercent ?? 0;
  const capturedCents =
    options.settledTotalCents ?? askedCents - Math.ceil((askedCents * appliedPercent) / 100);

  const insideWindow = new Date(reef.startsAt.getTime() - 72 * 60 * 60 * 1000);
  const pastDeadline = new Date(reef.startsAt.getTime() - 1 * 60 * 60 * 1000);
  return { db, shop, reef, bookingId, bookingIds, capturedCents, insideWindow, pastDeadline };
}

describe("refundBookingOnCancellation", () => {
  it("refunds a Stripe payment in full inside the window and flips the row to refunded", async () => {
    const { db, shop, bookingId, capturedCents, insideWindow } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded", refundId: "re_ok" }, [], capturedCents),
    );
    expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    const payment = await getBookingPayment(db, shop.id, bookingId);
    expect(payment?.status).toBe("refunded");
    expect(payment?.amountCents).toBe(0);
    expect(payment?.providerRef).toBe("re_ok");
  });

  it("forfeits past the deadline and moves no money", async () => {
    const { db, shop, bookingId, pastDeadline } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: pastDeadline },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "forfeit" });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("declines to automate when the trip states no window", async () => {
    const { db, shop, bookingId, insideWindow } = await paidBookingContext(null);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "no_policy" });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("hands a counter (non-Stripe) payment to staff", async () => {
    const { db, shop, bookingId, insideWindow } = await paidBookingContext(48);
    await setBookingPayment(db, { shopId: shop.id, bookingId, status: "unpaid", currency: "usd" });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      amountCents: REEF_PRICE_CENTS,
      note: "cash at counter",
    });
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "manual", reason: "not_stripe" });
  });

  it("hands a card payment topped up in cash to staff and never asks Stripe for it", async () => {
    const { db, shop, bookingId, insideWindow } = await paidBookingContext(48);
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
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded" }, calls),
    );
    expect(outcome).toEqual({ status: "manual", reason: "not_stripe" });
    expect(calls).toEqual([]);
  });

  it("hands a counter payment with no recorded amount to staff, never silently drops it", async () => {
    // The realistic manual mark: staff record "paid" with no amount. A cancel
    // inside the window still owes the diver a refund — it must reach staff.
    const { db, shop, bookingId, insideWindow } = await paidBookingContext(48);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId,
      status: "paid",
      currency: "usd",
      note: "cash at counter",
    });
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "manual", reason: "not_stripe" });
  });

  it("routes a Stripe not_refundable (record/Stripe mismatch) to staff review", async () => {
    const { db, shop, bookingId, insideWindow } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "not_refundable" }),
    );
    expect(outcome).toEqual({ status: "manual", reason: "not_refundable" });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("reports unpaid when nothing was captured", async () => {
    const { db, shop, reef, insideWindow } = await paidBookingContext(48);
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: reef.id,
        fullName: "Unpaid Uma",
        email: "uma@example.com",
      },
    ]);
    if (!party.ok) throw new Error("booking failed");
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId: party.bookings[0].bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "unpaid" });
  });

  it("leaves the payment paid when Stripe refuses the refund", async () => {
    const { db, shop, bookingId, insideWindow } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "failed" }),
    );
    expect(outcome).toEqual({ status: "failed" });
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  // PAY-C1: two divers on one payment intent, each cancelling for the same
  // amount. A key derived from the payment intent + amount would be identical
  // for both, so Stripe would replay the first refund and return it again —
  // both local rows would read "refunded" while only one diver got money back.
  it("issues two distinctly-keyed refunds when two party members cancel for the same amount", async () => {
    const { db, shop, bookingIds, capturedCents, insideWindow } = await paidBookingContext(48);
    const refundCalls: RefundCall[] = [];
    const provider = fakeCheckout(
      { status: "refunded", refundId: "re_party" },
      refundCalls,
      capturedCents,
    );

    for (const bookingId of bookingIds) {
      const outcome = await refundBookingOnCancellation(
        db,
        { shopId: shop.id, bookingId, now: insideWindow },
        provider,
      );
      expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    }

    expect(refundCalls).toHaveLength(2);
    // Same session, same amount — and still two different keys, so Stripe
    // treats them as the two separate refunds they are.
    expect(refundCalls[0].sessionId).toBe(refundCalls[1].sessionId);
    expect(refundCalls[0].amountCents).toBe(refundCalls[1].amountCents);
    expect(refundCalls[0].idempotencyKey).not.toBe(refundCalls[1].idempotencyKey);
    expect(refundCalls[0].idempotencyKey).toBeTruthy();

    for (const bookingId of bookingIds) {
      const payment = await getBookingPayment(db, shop.id, bookingId);
      expect(payment?.status).toBe("refunded");
      expect(payment?.amountCents).toBe(0);
    }
  });

  // PAY-H1/H2 end to end: the refund is whatever Stripe actually collected for
  // this diver — their discounted trip fee *and* their gear — never the
  // pre-discount, gear-less list price the shop quoted.
  it("refunds what Stripe collected on a discounted checkout, gear included", async () => {
    const GEAR_CENTS = 6_000;
    // Asked: (18000 + 18000) + 6000 gear = 42000. Stripe took 10% off: 37800.
    const { db, shop, bookingIds, capturedCents, insideWindow } = await paidBookingContext(48, {
      gearCents: GEAR_CENTS,
      settledTotalCents: 37_800,
    });
    const refundCalls: RefundCall[] = [];
    const provider = fakeCheckout(
      { status: "refunded", refundId: "re_promo" },
      refundCalls,
      capturedCents,
    );

    // The gear diver's share of what settled: 24000/42000 of 37800 = 21600.
    const gearOutcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId: bookingIds[0], now: insideWindow },
      provider,
    );
    expect(gearOutcome).toEqual({ status: "refunded", amountCents: 21_600 });
    // The other diver's share: 18000/42000 of 37800 = 16200 — less than the
    // $180 list price, which is exactly the money the shop kept.
    const plainOutcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId: bookingIds[1], now: insideWindow },
      provider,
    );
    expect(plainOutcome).toEqual({ status: "refunded", amountCents: 16_200 });

    expect(refundCalls.map((call) => call.amountCents)).toEqual([21_600, 16_200]);
    // Nothing more than Stripe collected leaves the shop's account.
    expect(refundCalls.reduce((total, call) => total + (call.amountCents ?? 0), 0)).toBe(37_800);
  });

  // PAY-M3: the branch where Stripe reported no `amount_total` at all —
  // `refreshCheckoutFromStripe` and the daily checkout-recovery scan both
  // forward a `number | null`, and both webhook arms tolerate a missing one.
  // A *discounted party* on that branch used to be recorded at quoted,
  // pre-discount amounts, so the two per-booking figures summed above what the
  // single shared payment intent captured. The first canceller reversed their
  // inflated share out of the shared pot and the second was refused money that
  // had already gone to someone else — surfacing as `manual`, not an error,
  // which is how it stayed invisible.
  it("keeps both party members whole on a discounted checkout Stripe reported no total for", async () => {
    // Asked 2 × $180 = $360; the shop's own 20% code took $72, so the intent
    // captured $288 — and Stripe never told us, because no amount_total came.
    const { db, shop, bookingIds, capturedCents, insideWindow } = await paidBookingContext(48, {
      discountPercent: 20,
    });
    expect(capturedCents).toBe(28_800);

    // Each diver is recorded at their share of what can have been captured,
    // not at the $180 they were quoted.
    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.amountCents).toBe(14_400);
    }

    const refundCalls: RefundCall[] = [];
    const provider = fakeCheckout(
      { status: "refunded", refundId: "re_party_promo" },
      refundCalls,
      capturedCents,
    );

    // Both cancel. Neither is refused, and the second gets exactly as much as
    // the first — the failure mode was the first one draining the pot.
    for (const bookingId of bookingIds) {
      const outcome = await refundBookingOnCancellation(
        db,
        { shopId: shop.id, bookingId, now: insideWindow },
        provider,
      );
      expect(outcome).toEqual({ status: "refunded", amountCents: 14_400 });
    }

    // Nothing more than the intent captured ever leaves the shop's account.
    expect(refundCalls.reduce((total, call) => total + (call.amountCents ?? 0), 0)).toBe(28_800);
    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("refunded");
    }
  });

  // PAY-M3, the last flavor: the same no-`amount_total` branch, but the code
  // spent is a **trip-scoped last-minute deal**. That one is Stripe's object
  // end to end — it left no local trace on the checkout at all, so the
  // completion could not tell it from an undiscounted session and recorded both
  // divers at the full $180 they were quoted, $360 against an intent that only
  // ever captured $288. The first canceller reversed $180 out of that pot and
  // the second was refused $180 that had already gone to someone else,
  // surfacing as `manual` rather than as an error. Closed by snapshotting the
  // applied percent on the checkout row at session-creation time.
  it("keeps both party members whole on a trip-deal checkout Stripe reported no total for", async () => {
    // Asked 2 × $180 = $360; the trip's own 20% last-minute deal took $72, so
    // the intent captured $288 — and Stripe never told us, because no
    // amount_total came.
    const { db, shop, bookingIds, capturedCents, insideWindow } = await paidBookingContext(48, {
      tripDiscountPercent: 20,
    });
    expect(capturedCents).toBe(28_800);

    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.amountCents).toBe(14_400);
    }

    const refundCalls: RefundCall[] = [];
    const provider = fakeCheckout(
      { status: "refunded", refundId: "re_party_trip_promo" },
      refundCalls,
      capturedCents,
    );

    // Both cancel. Neither is refused, and the second gets exactly as much as
    // the first — the failure mode was the first one draining the pot.
    for (const bookingId of bookingIds) {
      const outcome = await refundBookingOnCancellation(
        db,
        { shopId: shop.id, bookingId, now: insideWindow },
        provider,
      );
      expect(outcome).toEqual({ status: "refunded", amountCents: 14_400 });
    }

    // Nothing more than the intent captured ever leaves the shop's account.
    expect(refundCalls.reduce((total, call) => total + (call.amountCents ?? 0), 0)).toBe(28_800);
    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("refunded");
    }
  });

  // The cancel action is one tap on a roster row, and taps get repeated: a
  // double-click, a retried server action, a staffer refreshing the page they
  // weren't sure had gone through. Each of those re-enters here on a booking
  // whose payment already reads `refunded`, and the only acceptable answer is
  // that Stripe is not asked for anything a second time. The refunded status
  // is what holds it — not the idempotency key, which is minted fresh per
  // attempt on purpose (PAY-C1) and would happily issue a second real refund.
  it("moves no money the second time a canceled booking is refunded", async () => {
    const { db, shop, bookingId, insideWindow } = await paidBookingContext(48);
    const refundCalls: RefundCall[] = [];
    const provider = fakeCheckout({ status: "refunded", refundId: "re_once" }, refundCalls);

    expect(
      await refundBookingOnCancellation(
        db,
        { shopId: shop.id, bookingId, now: insideWindow },
        provider,
      ),
    ).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    expect(refundCalls).toHaveLength(1);

    // `unpaid` is the honest word for it: there is nothing captured left to
    // return. The diver is not refunded twice, and the row is not rewritten.
    expect(
      await refundBookingOnCancellation(
        db,
        { shopId: shop.id, bookingId, now: insideWindow },
        provider,
      ),
    ).toEqual({ status: "unpaid" });
    expect(refundCalls).toHaveLength(1);
    const payment = await getBookingPayment(db, shop.id, bookingId);
    expect(payment).toMatchObject({
      status: "refunded",
      amountCents: 0,
      providerRef: "re_once",
    });
  });

  it("is tenant-scoped: another shop cannot refund this booking", async () => {
    const { db, bookingId, insideWindow } = await paidBookingContext(48);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: crypto.randomUUID(), bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded" }),
    );
    expect(outcome).toEqual({ status: "failed" });
  });
});

/**
 * The booking-level refund claim, from the ordering side.
 *
 * PGlite is single-connection, so the `FOR UPDATE` in `claimBookingRefund`
 * never actually blocks here and deleting it would leave every test below
 * green. What these pin is the *decision*: which refusal code each state
 * produces, and that a refused attempt asks Stripe for nothing and leaves no
 * intent behind. The lock's presence is asserted under genuine contention in
 * `src/db/money/refunds.postgres.test.ts`, the same division `claimOrderRefund`'s
 * tests already draw.
 */
describe("the booking refund claim", () => {
  /** A `started` refund intent for this seat, the way a live attempt leaves one. */
  async function liveRefundIntent(
    db: Awaited<ReturnType<typeof paidBookingContext>>["db"],
    shopId: string,
    bookingId: string,
  ) {
    return startPaymentOperation(db, { shopId, kind: "refund", bookingId });
  }

  async function refundIntentsFor(
    db: Awaited<ReturnType<typeof paidBookingContext>>["db"],
    bookingId: string,
  ) {
    return db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.bookingId, bookingId));
  }

  it("refuses a diver cancellation while another refund of the seat is at Stripe", async () => {
    const { db, shop, bookingId, capturedCents, insideWindow } = await paidBookingContext(48);
    await liveRefundIntent(db, shop.id, bookingId);
    const calls: RefundCall[] = [];

    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "refunded", refundId: "re_second" }, calls, capturedCents),
    );

    // Refused *locally*, before the network, and told apart from `failed` —
    // which would send a staffer back to press the button again.
    expect(outcome).toEqual({ status: "in_progress" });
    expect(calls).toEqual([]);
    // The refused attempt claimed nothing, so the money trail still shows one.
    expect(await refundIntentsFor(db, bookingId)).toHaveLength(1);
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("refuses a shop cancellation the same way", async () => {
    const { db, shop, bookingId, capturedCents } = await paidBookingContext(null);
    await liveRefundIntent(db, shop.id, bookingId);
    const calls: RefundCall[] = [];

    const outcome = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "refunded", refundId: "re_second" }, calls, capturedCents),
    );

    expect(outcome).toEqual({ status: "in_progress" });
    // The diver is still told the truth: money is owed and the shop will be in
    // touch. Never `refunded` — the pass holding the claim may still fail.
    expect(shopCancellationPaymentStory(outcome)).toBe("refund_owed");
    expect(calls).toEqual([]);
  });

  it("stops blocking once an abandoned attempt goes stale", async () => {
    const { db, shop, bookingId, capturedCents, insideWindow } = await paidBookingContext(48);
    // A process that died mid-refund: its intent is still `started` and will
    // never resolve itself. A claim guards one Stripe round trip, never a seat
    // forever.
    await liveRefundIntent(db, shop.id, bookingId);
    const calls: RefundCall[] = [];
    const checkout = fakeCheckout({ status: "refunded", refundId: "re_ok" }, calls, capturedCents);

    // The bound is read off the *database's* clock, the one that stamped
    // `started_at` — the frozen `DIVEDAY_CLOCK` never reaches it, so a bound
    // derived from `nowDate()` would compare two different clocks (`dbNow`).
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow, staleBefore: await dbNowPlus(db, 1_000) },
      checkout,
    );

    expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    expect(calls).toHaveLength(1);
    // The abandoned intent is left exactly as the dead process left it — this
    // guard ignores it, it does not rewrite someone else's money trail.
    const intents = await refundIntentsFor(db, bookingId);
    expect(intents.filter((intent) => intent.status === "started")).toHaveLength(1);
  });

  it("refuses rather than reverses again when Stripe already paid out on a stalled attempt", async () => {
    const { db, shop, bookingId, capturedCents, insideWindow } = await paidBookingContext(48);
    // An attempt that reached Stripe and died before its local write: the
    // intent still reads `started` and carries the refund id, which is durable
    // evidence money moved. On a shared party checkout the charge still has
    // another seat's fare on it, so Stripe's own over-refund rejection would
    // not catch a second reversal — this refusal is the only thing that does.
    const stalled = await liveRefundIntent(db, shop.id, bookingId);
    await db
      .update(paymentOperationIntents)
      .set({ stripeObjectId: "re_already_sent" })
      .where(eq(paymentOperationIntents.id, stalled.id));
    const calls: RefundCall[] = [];

    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow, staleBefore: await dbNowPlus(db, 1_000) },
      fakeCheckout({ status: "refunded", refundId: "re_second" }, calls, capturedCents),
    );

    expect(outcome).toEqual({ status: "needs_reconciliation" });
    expect(calls).toEqual([]);
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("never reverses twice when Stripe never answered the first refund", async () => {
    const { db, shop, bookingId, capturedCents, insideWindow } = await paidBookingContext(48);
    const calls: RefundCall[] = [];

    // The refund went out and the answer never came back: a timeout, a reset
    // connection. Stripe may well have reversed the money. Recording that as
    // `failed` let the next press mint a fresh intent, so a fresh idempotency
    // key, and Stripe reversed the seat a second time.
    const first = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow },
      fakeCheckout({ status: "unanswered" }, calls, capturedCents),
    );
    expect(first).toEqual({ status: "needs_reconciliation" });
    const [intent] = await refundIntentsFor(db, bookingId);
    expect(intent).toMatchObject({ status: "started", errorMessage: "unanswered" });

    // The second press, past the stale horizon, from a staffer who read the
    // first as a failure.
    const second = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId, now: insideWindow, staleBefore: await dbNowPlus(db, 1_000) },
      fakeCheckout({ status: "refunded", refundId: "re_second" }, calls, capturedCents),
    );

    expect(second).toEqual({ status: "needs_reconciliation" });
    expect(calls).toHaveLength(1);
    expect(await refundIntentsFor(db, bookingId)).toHaveLength(1);
    expect((await getBookingPayment(db, shop.id, bookingId))?.status).toBe("paid");
  });

  it("refuses a shop cancellation after an unanswered refund the same way", async () => {
    const { db, shop, bookingId, capturedCents } = await paidBookingContext(null);
    const calls: RefundCall[] = [];

    const first = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId },
      fakeCheckout({ status: "unanswered" }, calls, capturedCents),
    );
    const second = await refundBookingOnShopCancellation(
      db,
      { shopId: shop.id, bookingId, staleBefore: await dbNowPlus(db, 1_000) },
      fakeCheckout({ status: "refunded", refundId: "re_second" }, calls, capturedCents),
    );

    expect(first).toEqual({ status: "needs_reconciliation" });
    expect(second).toEqual({ status: "needs_reconciliation" });
    expect(shopCancellationPaymentStory(second)).toBe("refund_owed");
    expect(calls).toHaveLength(1);
  });

  it("refunds a party seat beside a companion's canceled seat that money landed on", async () => {
    const { db, shop, bookingIds, capturedCents, insideWindow } = await paidBookingContext(48, {
      secondCancelledBeforeSettling: true,
    });
    const [paidId, cancelledId] = bookingIds;
    if (!paidId || !cancelledId) throw new Error("party of two expected");
    expect(await listUnfinished(db, shop.id, "payment_operation")).toEqual([
      expect.objectContaining({ intent: expect.objectContaining({ bookingId: cancelledId }) }),
    ]);
    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId: paidId, now: insideWindow },
      fakeCheckout({ status: "refunded", refundId: "re_beside" }, [], capturedCents),
    );
    expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
  });

  it("does not refuse on another seat's in-flight refund", async () => {
    // The claim is per booking, not per payment intent. Two party members
    // cancelling at once are two genuine refunds off one shared charge
    // (PAY-C1), and neither may block the other.
    const { db, shop, bookingIds, capturedCents, insideWindow } = await paidBookingContext(48);
    const [first, second] = bookingIds;
    if (!first || !second) throw new Error("expected a party of two");
    await liveRefundIntent(db, shop.id, first);
    const calls: RefundCall[] = [];

    const outcome = await refundBookingOnCancellation(
      db,
      { shopId: shop.id, bookingId: second, now: insideWindow },
      fakeCheckout({ status: "refunded", refundId: "re_other" }, calls, capturedCents),
    );

    expect(outcome).toEqual({ status: "refunded", amountCents: REEF_PRICE_CENTS });
    expect(calls).toHaveLength(1);
  });
});
