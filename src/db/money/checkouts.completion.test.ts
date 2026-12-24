import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { askAnytime } from "@/db/bookings/interest-anytime";
import { cancelBooking } from "@/db/bookings/bookings";
import { checkoutsOfEitherPurpose } from "@/db/schema";
import { reseedShopMoneyInCurrency } from "@/db/shop-setup/shops.test-support";
import { getActiveTripPromoByCode } from "@/features/money/trip-promos";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { sendDeal } from "@/test/deal";
import { fakeCheckout, fakePromotions } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import {
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  startBookingCheckout,
} from "./checkouts";
import { checkoutContextFor, REEF_PRICE_CENTS, startInput } from "./checkouts.test-support";
import { getBookingPayment } from "./payments";
import { createShopPromoCode } from "./shop-promos";

/**
 * A live trip-scoped last-minute deal on `tripId`, minted the way a shop really
 * mints one — someone on the last-minute list, a real offer with a discount, then
 * the diver's typed code resolved back through `getActiveTripPromoByCode`. That
 * whole path leaves both shop-promo columns null on the checkout, which is
 * exactly the condition PAY-M3's last flavor lives in.
 */
async function sentTripDeal(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
  tripId: string,
  discountPercent: number,
) {
  await askAnytime(db, {
    shopId,
    fullName: "Nora Quinn",
    email: "nora@example.com",
    declaration: { level: "open_water" as const, noCertification: false, nitrox: false },
  });
  const blast = await sendDeal(
    db,
    { shopId, shopSlug: "blue-mantis", tripId, discountPercent },
    fakePromotions(),
  );
  if (!blast.ok) throw new Error(`last-minute blast failed: ${blast.reason}`);
  const promo = await getActiveTripPromoByCode(db, { shopId, tripId, code: blast.code });
  if (!promo) throw new Error("last-minute code did not resolve");
  return promo;
}

const ctx = fileScopedShopContext();
const checkoutContext = checkoutContextFor(ctx);

describe("checkout completion", () => {
  it("marks every covered booking paid through the shared payment gate", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    expect(completed?.status).toBe("completed");
    expect(completed?.completedAt).not.toBeNull();

    for (const bookingId of bookingIds) {
      const payment = await getBookingPayment(db, shop.id, bookingId);
      expect(payment?.status).toBe("paid");
      expect(payment?.amountCents).toBe(start.checkout.amountPerDiverCents);
      expect(payment?.provider).toBe("stripe");
      expect(payment?.providerRef).toBe(start.checkout.stripeSessionId);
    }
  });

  // PAY-H1/H2: `totalCents` is what DiveDay asked for; Stripe's `amount_total`
  // is what settled. The per-booking ledger — which is what a refund later
  // returns — must record the second, split across the party in proportion to
  // what each diver was asked for.
  it("records each diver's share of Stripe's settled total, gear included", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        gearLines: [
          { bookingId: bookingIds[0], description: "Rental gear — Pat", amountCents: 6_000 },
        ],
      },
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    // Asked: 18000 + 18000 + 6000 gear = 42000. Stripe collected 10% less.
    expect(start.checkout.totalCents).toBe(42_000);

    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: 37_800,
    });
    expect(completed?.settledTotalCents).toBe(37_800);

    // 24000/42000 and 18000/42000 of 37800 — and the two sum to exactly what
    // Stripe collected, with no orphan cent left unattributed.
    const gearPayment = await getBookingPayment(db, shop.id, bookingIds[0]);
    const plainPayment = await getBookingPayment(db, shop.id, bookingIds[1]);
    expect(gearPayment?.amountCents).toBe(21_600);
    expect(plainPayment?.amountCents).toBe(16_200);
    expect((gearPayment?.amountCents ?? 0) + (plainPayment?.amountCents ?? 0)).toBe(37_800);
  });

  it("splits a settled total that does not divide evenly without losing or inventing a cent", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    // An odd settled total across two equal shares: someone gets the extra cent.
    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: 33_333,
    });
    const amounts = await Promise.all(
      bookingIds.map(
        async (bookingId) => (await getBookingPayment(db, shop.id, bookingId))?.amountCents ?? 0,
      ),
    );
    expect(amounts.reduce((total, cents) => total + cents, 0)).toBe(33_333);
    expect([...amounts].sort()).toEqual([16_666, 16_667]);
  });

  // A settled figure above what the session asked for would scale *every*
  // share past its own ask (`allocateSettledTotal` splits proportionally and
  // has no basis for deciding whose the surplus is), and the inflated
  // `booking_payments.amountCents` is what a later refund reverses. No Stripe
  // path reaches it today — fixed `price_data` lines, no tax, no adjustable
  // quantity, no tipping — so a figure that arrives over the ask means an
  // assumption has changed, and it must surface as a log line, not as money.
  it("clamps a settled total reported above what the session asked for", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    expect(start.checkout.totalCents).toBe(REEF_PRICE_CENTS * 2);

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: REEF_PRICE_CENTS * 2 + 50_000,
    });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).toContain("checkout.settled_total_over_asked");
    logged.mockRestore();

    // Clamped before it is stored, so the per-booking rows still sum to
    // exactly the recorded settled total.
    expect(completed?.settledTotalCents).toBe(REEF_PRICE_CENTS * 2);
    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.amountCents).toBe(REEF_PRICE_CENTS);
    }
  });

  it("falls back to the asked amounts when Stripe reported no settled total and no code applied", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        gearLines: [
          { bookingId: bookingIds[0], description: "Rental gear — Pat", amountCents: 6_000 },
        ],
      },
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    // No settled figure exists, and none is invented — a completion is never
    // refused or recorded as zero over a missing total.
    expect(completed?.settledTotalCents).toBeNull();
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(24_000);
    expect((await getBookingPayment(db, shop.id, bookingIds[1]))?.amountCents).toBe(
      REEF_PRICE_CENTS,
    );
  });

  // PAY-M3: same branch, but a shop-wide code was spent. Recording the quoted
  // amounts here makes the per-booking rows sum above what the one shared
  // payment intent captured, and those rows are exactly what a cancellation
  // asks Stripe to reverse — so the first party member to cancel drains more
  // than their share of the pot. `shop_promo_codes.discount_percent` is NOT
  // NULL, so the net is reconstructible without asking Stripe anything.
  it("records a discounted party net of its own code when Stripe reported no settled total", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const promo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "party25", discountPercent: 25, scope: "all" },
      fakePromotions(),
    );
    if (!promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);

    const start = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        gearLines: [
          { bookingId: bookingIds[0], description: "Rental gear — Pat", amountCents: 6_000 },
        ],
        promotionCode: promo.promo.stripePromotionCodeId ?? undefined,
        shopPromo: {
          id: promo.promo.id,
          code: promo.promo.code,
          discountPercent: promo.promo.discountPercent,
        },
      },
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    expect(start.checkout.totalCents).toBe(42_000);

    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    // Stripe still reported nothing, so nothing is claimed as its evidence —
    // `settledTotalCents` stays null and a later delivery carrying a real
    // figure can still backfill it.
    expect(completed?.settledTotalCents).toBeNull();

    // $420 asked, 25% off = $315 the intent can have captured, split in
    // proportion to each diver's ask ($240 with gear, $180 without).
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(18_000);
    expect((await getBookingPayment(db, shop.id, bookingIds[1]))?.amountCents).toBe(13_500);
    const recorded = await Promise.all(
      bookingIds.map(
        async (bookingId) => (await getBookingPayment(db, shop.id, bookingId))?.amountCents ?? 0,
      ),
    );
    // The whole point: the per-booking rows no longer sum above the pot.
    expect(recorded.reduce((total, cents) => total + cents, 0)).toBe(31_500);
  });

  // PAY-M3's last flavor. A trip-scoped last-minute deal is Stripe's object end
  // to end: it fills neither promo column, so on this branch it used to be
  // indistinguishable from an undiscounted checkout and the party was recorded
  // at quoted, pre-discount amounts — above what the one shared payment intent
  // captured, which is the figure a later cancellation asks Stripe to reverse.
  // The applied percent is now snapshotted on the row at session-creation time,
  // so the reconstruction has something local and exact to read.
  it("records a party net of a trip-scoped last-minute deal when Stripe reported no settled total", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const tripPromo = await sentTripDeal(db, shop.id, reef.id, 25);

    const start = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        gearLines: [
          { bookingId: bookingIds[0], description: "Rental gear — Pat", amountCents: 6_000 },
        ],
        promotionCode: tripPromo.stripePromotionCodeId ?? undefined,
        tripPromo: {
          id: tripPromo.id,
          code: tripPromo.code,
          discountPercent: tripPromo.discountPercent,
        },
      },
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    expect(start.checkout.totalCents).toBe(42_000);
    // The snapshot itself: which deal, its code, and the percent Stripe was
    // told to take off — none of which the shop-wide columns can carry.
    expect(start.checkout.dealId).toBe(tripPromo.id);
    expect(start.checkout.promoCode).toBe(tripPromo.code);
    expect(start.checkout.appliedDiscountPercent).toBe(25);

    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    // Stripe reported nothing, so nothing is claimed as its evidence.
    expect(completed?.settledTotalCents).toBeNull();

    // $420 asked, 25% off = $315 the intent can have captured, split in
    // proportion to each diver's ask ($240 with gear, $180 without).
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(18_000);
    expect((await getBookingPayment(db, shop.id, bookingIds[1]))?.amountCents).toBe(13_500);
    const recorded = await Promise.all(
      bookingIds.map(
        async (bookingId) => (await getBookingPayment(db, shop.id, bookingId))?.amountCents ?? 0,
      ),
    );
    // The whole point: the per-booking rows no longer sum above the pot.
    expect(recorded.reduce((total, cents) => total + cents, 0)).toBe(31_500);
  });

  // A trip deal spends nothing on the checkout row unless it is actually handed
  // to Stripe. Snapshotting a promotion the session never applied would
  // understate what it captured and under-refund every diver on it.
  it("snapshots no discount when a resolved deal was never handed to Stripe", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const tripPromo = await sentTripDeal(db, shop.id, reef.id, 25);

    const start = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        // Resolved, but no `promotionCode` — Stripe is told nothing.
        tripPromo: {
          id: tripPromo.id,
          code: tripPromo.code,
          discountPercent: tripPromo.discountPercent,
        },
      },
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    expect(start.checkout.appliedDiscountPercent).toBeNull();
    expect(start.checkout.dealId).toBeNull();

    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });
    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.amountCents).toBe(REEF_PRICE_CENTS);
    }
  });

  // Stripe Checkout takes one promotion code per session, so at most one
  // source can ever be the one it applied. A caller handing over both must not
  // record two — the row would claim a shop-wide redemption that was never
  // spent, and the reconstruction would have two percents and no way to tell
  // which was Stripe's. The trip deal wins (the caller's own resolution order)
  // and the shop-wide code is recorded nowhere.
  it("records one deal when a caller supplies both", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const tripPromo = await sentTripDeal(db, shop.id, reef.id, 25);
    const shopPromo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "both10", discountPercent: 10, scope: "all" },
      fakePromotions(),
    );
    if (!shopPromo.ok) throw new Error(`promo creation failed: ${shopPromo.reason}`);

    const start = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        promotionCode: tripPromo.stripePromotionCodeId ?? undefined,
        tripPromo: {
          id: tripPromo.id,
          code: tripPromo.code,
          discountPercent: tripPromo.discountPercent,
        },
        shopPromo: {
          id: shopPromo.promo.id,
          code: shopPromo.promo.code,
          discountPercent: shopPromo.promo.discountPercent,
        },
      },
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    expect(start.checkout.dealId).toBe(tripPromo.id);
    expect(start.checkout.appliedDiscountPercent).toBe(25);
  });

  it("prefers Stripe's own settled total over the reconstruction whenever there is one", async () => {
    // The reconstruction is a fallback, never a second opinion: a real
    // `amount_total` (a promo that only partly applied, a code Stripe refused)
    // always wins over what the code's percentage suggests (PAY-M3).
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const promo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "half50", discountPercent: 50, scope: "all" },
      fakePromotions(),
    );
    if (!promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);
    const start = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        promotionCode: promo.promo.stripePromotionCodeId ?? undefined,
        shopPromo: {
          id: promo.promo.id,
          code: promo.promo.code,
          discountPercent: promo.promo.discountPercent,
        },
      },
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    // Stripe says it took $300 of the $360 asked, not the $180 a 50% code
    // would imply.
    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: 30_000,
    });
    expect(completed?.settledTotalCents).toBe(30_000);
    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.amountCents).toBe(15_000);
    }
  });

  it("splits a zero-decimal currency's settled total in whole minor units", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await reseedShopMoneyInCurrency(db, shop.id, "jpy");
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    // ¥36,000 asked, ¥32,401 settled — the odd yen goes to exactly one diver;
    // there is no sub-unit to hide it in (docs ADR 20260731-shop-currency).
    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: 32_401,
    });
    const amounts = await Promise.all(
      bookingIds.map(
        async (bookingId) => (await getBookingPayment(db, shop.id, bookingId))?.amountCents ?? 0,
      ),
    );
    expect([...amounts].sort()).toEqual([16_200, 16_201]);
    expect(amounts.every(Number.isInteger)).toBe(true);
  });

  it("never marks a canceled booking paid from a checkout completed after the cancel (security review finding)", async () => {
    // A diver can cancel/reschedule their own booking (docs ADR
    // 20260821-the-diver-may-release-their-own-seat) while a Stripe Checkout for that
    // same booking is still open in another tab; completing it afterward
    // must not attribute the payment to a booking that no longer exists.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, [bookingIds[0]]),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    await cancelBooking(db, shop.id, bookingIds[0]);

    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    // The checkout itself still completes — a retried webhook delivery must
    // not reprocess it — but the cancelled booking is never marked paid.
    expect(completed?.status).toBe("completed");
    const payment = await getBookingPayment(db, shop.id, bookingIds[0]);
    expect(payment).toBeNull();
  });

  it("ignores a completion for a checkout already marked expired locally (Codex finding)", async () => {
    // Marking a checkout `expired` locally (a departed/cancelled trip, a
    // booking settled elsewhere, or a reactivated-booking reschedule
    // retiring its earlier abandoned session) doesn't reach Stripe — the
    // hosted session can still genuinely be completed there afterward, on
    // its own longer clock. A completion arriving for a non-pending
    // checkout must be ignored, not resurrect it into "completed" and
    // attribute a stale price to whatever the booking is now.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, [bookingIds[0]]),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    await markCheckoutExpiredBySessionId(db, start.checkout.stripeSessionId);

    const result = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    expect(result).toBeNull();
    const [row] = await db
      .select()
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, start.checkout.id));
    expect(row?.status).toBe("expired");
    expect(row?.completedAt).toBeNull();
    expect(await getBookingPayment(db, shop.id, bookingIds[0])).toBeNull();
  });

  it("is idempotent: a second completion changes nothing", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    const first = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    const second = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    expect(second?.completedAt).toEqual(first?.completedAt);
  });

  it("ignores an unknown session id", async () => {
    const { db } = await checkoutContext();
    expect(await markCheckoutPaidBySessionId(db, { stripeSessionId: "cs_unknown" })).toBeNull();
    expect(await markCheckoutExpiredBySessionId(db, "cs_unknown")).toBeNull();
  });

  // Defense-in-depth (security review finding): a webhook event whose
  // top-level `account` disagrees with the checkout's own connected account
  // is refused even though the session id alone already matched a row.
  it("refuses to mark a checkout paid or expired when the expected account doesn't match", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    expect(
      await markCheckoutPaidBySessionId(db, {
        stripeSessionId: start.checkout.stripeSessionId,
        expectedAccountId: "acct_evil",
      }),
    ).toBeNull();
    expect(
      await markCheckoutExpiredBySessionId(db, start.checkout.stripeSessionId, "acct_evil"),
    ).toBeNull();
    for (const bookingId of bookingIds) {
      expect(await getBookingPayment(db, shop.id, bookingId)).toBeNull();
    }

    // The real account still works.
    const completed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      expectedAccountId: "acct_test",
    });
    expect(completed?.status).toBe("completed");
  });

  it("never expires a checkout that already completed", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });
    expect(await markCheckoutExpiredBySessionId(db, start.checkout.stripeSessionId)).toBeNull();
    const payment = await getBookingPayment(db, shop.id, bookingIds[0]);
    expect(payment?.status).toBe("paid");
  });

  // CR-004: fault injection — simulate a crash between the checkout-status
  // write and the booking-payment cascade (as could happen before both were
  // one transaction) by forcing the checkout straight to "completed" without
  // ever writing the booking payment, then prove a replay of the same
  // webhook self-heals rather than short-circuiting on "already completed".
  it("replay repairs a booking payment left unwritten by a prior partial run", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    await db
      .update(checkoutsOfEitherPurpose)
      .set({ status: "completed", completedAt: nowDate() })
      .where(eq(checkoutsOfEitherPurpose.id, start.checkout.id));
    for (const bookingId of bookingIds) {
      expect(await getBookingPayment(db, shop.id, bookingId)).toBeNull();
    }

    const replayed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
    });
    expect(replayed?.status).toBe("completed");
    for (const bookingId of bookingIds) {
      const payment = await getBookingPayment(db, shop.id, bookingId);
      expect(payment?.status).toBe("paid");
      expect(payment?.providerRef).toBe(start.checkout.stripeSessionId);
    }
  });

  it("backfills a settled total a first completion never carried, and never rewrites one it did", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");

    // A first delivery with no total at all (an odd payload, an internal
    // repair run) settles the bookings at the asked price…
    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(
      REEF_PRICE_CENTS,
    );

    // …and a later one carrying Stripe's figure repairs both the checkout and
    // the per-booking amounts.
    const repaired = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: 30_000,
    });
    expect(repaired?.settledTotalCents).toBe(30_000);
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(15_000);

    // A third delivery claiming something else never overwrites the recorded
    // evidence — the first settled figure stands.
    const replayed = await markCheckoutPaidBySessionId(db, {
      stripeSessionId: start.checkout.stripeSessionId,
      settledTotalCents: 1,
    });
    expect(replayed?.settledTotalCents).toBe(30_000);
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(15_000);
  });

  // CR-004: a duplicate or out-of-order webhook must never regress a booking
  // a human already refunded back to "paid".
  it("does not regress an already-refunded booking back to paid on a duplicate webhook", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const start = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });

    const refundedBookingId = bookingIds[0];
    if (!refundedBookingId) throw new Error("expected at least one booking");
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: refundedBookingId,
      status: "refunded",
      amountCents: 0,
      currency: "usd",
      provider: "stripe",
      providerRef: "re_manual",
    });

    // A delayed/duplicate delivery of the same "paid" event arrives late.
    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });

    const payment = await getBookingPayment(db, shop.id, refundedBookingId);
    expect(payment?.status).toBe("refunded");
    expect(payment?.providerRef).toBe("re_manual");
  });
});
