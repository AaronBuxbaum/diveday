import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { checkoutsOfEitherPurpose } from "@/db/schema";
import { setShopPassThroughFee } from "@/db/shop-setup/shops";
import { editTrip, getTripRoster } from "@/db/trips/trips";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakePromotions, recordingCheckout } from "@/test/fakes";
import {
  getLatestCheckoutForBooking,
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  startBookingCheckout,
} from "./checkouts";
import { checkoutContextFor, REEF_PRICE_CENTS, startInput } from "./checkouts.test-support";
import { getBookingPayment } from "./payments";
import { createShopPromoCode } from "./shop-promos";

const ctx = fileScopedShopContext();
const checkoutContext = checkoutContextFor(ctx);

describe("startBookingCheckout", () => {
  it("reuses an open pending checkout instead of minting a second session", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.reused).toBe(true);
    expect(second.checkout.id).toBe(first.checkout.id);
  });

  it("mints a fresh session when the hosted page was erased off the pending row", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    // What an erasure leaves behind: the row stays `pending` and unexpired, and
    // covers exactly this party, but its hosted page is gone because it was
    // minted with an address a diver asked to have destroyed
    // (`anonymizeDiver`, src/features/records/anonymize/). Reuse must not
    // resurrect it — there is nothing to hand back — and must not refuse the
    // party either.
    await db
      .update(checkoutsOfEitherPurpose)
      .set({ checkoutUrl: null })
      .where(eq(checkoutsOfEitherPurpose.id, first.checkout.id));

    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.reused).toBe(false);
    expect(second.checkout.id).not.toBe(first.checkout.id);
    expect(second.checkout.checkoutUrl).toContain("checkout.stripe.com");
  });

  it("mints a fresh session when the party composition changed", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");

    // One party member drops out; the old two-seat session must not be
    // reused for the one-seat request — its quantity/total cover a
    // different party, and completing it would mark the wrong bookings paid.
    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, [bookingIds[0]]),
      provider,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.reused).toBe(false);
    expect(second.checkout.id).not.toBe(first.checkout.id);
    expect(second.checkout.totalCents).toBe(REEF_PRICE_CENTS);
  });

  /**
   * PAY-L2. A pending session is evidence of what the diver was quoted *then*,
   * and Stripe holds that figure for the life of the session — completing it
   * later charges the old amount, whatever the trip now costs. So reuse is only
   * safe while the amounts still agree: `stillQuotesCurrentCharge` re-derives
   * the charge on every reuse and retires a session that no longer matches.
   *
   * These are the shapes that move the figure. Each one asserts three things:
   * a fresh session was minted, it carries today's amount, and the stale row is
   * locally `expired` so no later completion can attribute the old price to
   * this seat (`markCheckoutPaidBySessionId` refuses a non-pending checkout).
   */
  async function reprice(
    db: Awaited<ReturnType<typeof checkoutContext>>["db"],
    shopId: string,
    reef: Awaited<ReturnType<typeof checkoutContext>>["reef"],
    patch: { priceCents?: number | null; depositCents?: number | null },
  ) {
    await editTrip(db, shopId, reef.id, {
      title: reef.title,
      startsAt: reef.startsAt,
      endsAt: reef.endsAt,
      capacity: reef.capacity,
      plannedDives: reef.plannedDives,
      priceCents: REEF_PRICE_CENTS,
      ...patch,
    });
  }

  async function checkoutStatus(
    db: Awaited<ReturnType<typeof checkoutContext>>["db"],
    checkoutId: string,
  ) {
    const [row] = await db
      .select({ status: checkoutsOfEitherPurpose.status })
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
    return row?.status ?? null;
  }

  it("mints a fresh session when the trip's price changed under a pending one", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    expect(first.checkout.amountPerDiverCents).toBe(REEF_PRICE_CENTS);

    // The shop raises the fare while the diver's tab sits open on the old one.
    await reprice(db, shop.id, reef, { priceCents: 21_000 });

    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.reused).toBe(false);
    expect(second.checkout.id).not.toBe(first.checkout.id);
    expect(second.checkout.amountPerDiverCents).toBe(21_000);
    expect(second.checkout.totalCents).toBe(42_000);
    // Retired locally, so a completion arriving for it later is ignored rather
    // than marking this seat paid at the old price.
    expect(await checkoutStatus(db, first.checkout.id)).toBe("expired");
  });

  it("mints a fresh session when a price cut would otherwise overcharge the diver", async () => {
    // The direction that matters most: reusing here bills the diver more than
    // the trip now costs, and they would never see the difference — the hosted
    // page shows the figure the *old* session was minted for.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");

    await reprice(db, shop.id, reef, { priceCents: 9_000 });

    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!second.ok) throw new Error("second checkout failed");
    expect(second.reused).toBe(false);
    expect(second.checkout.amountPerDiverCents).toBe(9_000);
    expect(await checkoutStatus(db, first.checkout.id)).toBe("expired");
  });

  it("mints a fresh session when a deposit policy arrives after the session did", async () => {
    // Same amount arithmetic, different meaning: the old session charges the
    // whole fare and says so on Stripe's hosted page, while the trip now asks
    // for a deposit with a balance due later. Reusing it charges the diver four
    // times what the shop is now asking for up front.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    expect(first.checkout.isDeposit).toBe(false);

    await reprice(db, shop.id, reef, { depositCents: 5_000 });

    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!second.ok) throw new Error("second checkout failed");
    expect(second.reused).toBe(false);
    expect(second.checkout.isDeposit).toBe(true);
    expect(second.checkout.amountPerDiverCents).toBe(5_000);
    expect(await checkoutStatus(db, first.checkout.id)).toBe("expired");
  });

  it("mints a fresh session when the diver's gear selection changed the total", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    expect(first.checkout.totalCents).toBe(REEF_PRICE_CENTS * 2);

    const second = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        gearLines: [
          { bookingId: bookingIds[0], description: "Rental gear — Pat", amountCents: 6_000 },
        ],
      },
      provider,
    );
    if (!second.ok) throw new Error("second checkout failed");
    expect(second.reused).toBe(false);
    expect(second.checkout.totalCents).toBe(REEF_PRICE_CENTS * 2 + 6_000);
    expect(await checkoutStatus(db, first.checkout.id)).toBe("expired");
  });

  it("mints a fresh session when the diver now has a promotion the old one lacks", async () => {
    // The diver typed a code after abandoning the first tab. Reusing charges
    // full price with the code silently dropped.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    expect(first.checkout.appliedDiscountPercent).toBeNull();

    const promo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "later20", discountPercent: 20, scope: "all" },
      fakePromotions(),
    );
    if (!promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);

    const second = await startBookingCheckout(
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
      provider,
    );
    if (!second.ok) throw new Error("second checkout failed");
    expect(second.reused).toBe(false);
    expect(second.checkout.appliedDiscountPercent).toBe(20);
    expect(await checkoutStatus(db, first.checkout.id)).toBe("expired");
  });

  /**
   * A pass-through fee is money the shop collects for a third
   * party and remits in full, so a promotion may not touch it — and Stripe
   * offers no way to say so on a Checkout line (a coupon's `applies_to` names
   * Product ids; these lines are inline `price_data`). The discount is
   * therefore worked out against the discountable lines and handed over as a
   * fixed amount.
   */
  it("never lets a promotion discount the pass-through fee", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const promo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "half", discountPercent: 50, scope: "all" },
      fakePromotions(),
    );
    if (!promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);
    const seen = recordingCheckout();

    const outcome = await startBookingCheckout(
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
      seen.provider,
      fakePromotions({
        async createSessionDiscount(request) {
          // Half of the two seats, and not one cent of the two park fees.
          expect(request.amountOffCents).toBe(REEF_PRICE_CENTS);
          expect(request.currency).toBe("usd");
          return { status: "created", stripeCouponId: "coupon_session" };
        },
      }),
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.checkout.passThroughCents).toBe(3_000);
    // The fixed-amount coupon, not the percent code — handing Stripe the code
    // is what took 50% of the park fee out of the shop's margin.
    expect(seen.requests[0]?.promotionCouponId).toBe("coupon_session");
    expect(seen.requests[0]?.promotionCode).toBeUndefined();
  });

  it("hands Stripe the shop's own code when there is no pass-through fee to protect", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const promo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "plain20", discountPercent: 20, scope: "all" },
      fakePromotions(),
    );
    if (!promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);
    const seen = recordingCheckout();

    await startBookingCheckout(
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
      seen.provider,
      fakePromotions({
        async createSessionDiscount() {
          throw new Error("no session coupon should be minted without a pass-through fee");
        },
      }),
    );

    expect(seen.requests[0]?.promotionCode).toBe(promo.promo.stripePromotionCodeId);
    expect(seen.requests[0]?.promotionCouponId).toBeUndefined();
  });

  // A booking that cannot be made is worse than one rare, logged over-discount,
  // and the fallback is exactly the behaviour this replaced.
  it("still mints the session when the fixed-amount coupon cannot be created", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const promo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "outage", discountPercent: 20, scope: "all" },
      fakePromotions(),
    );
    if (!promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);
    const seen = recordingCheckout();

    const outcome = await startBookingCheckout(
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
      seen.provider,
      fakePromotions({
        async createSessionDiscount() {
          return { status: "failed" };
        },
      }),
    );

    expect(outcome.ok).toBe(true);
    expect(seen.requests[0]?.promotionCouponId).toBeUndefined();
    expect(seen.requests[0]?.promotionCode).toBe(promo.promo.stripePromotionCodeId);
  });

  it("keeps a quoted discount when the reusing caller resolved no promotion", async () => {
    // The counterweight, and the reason the promo comparison is one-directional.
    // "Finish paying" (`payForBooking`, src/app/s/[shopSlug]/trips/[id]/actions.ts)
    // and the ready page's Pay button resolve no code at all — a diver who is
    // simply returning to a session they already have has entered nothing. If
    // "no code now" counted as a change, every return trip would retire the
    // discounted session and re-mint at full price, which is the exact harm
    // this ticket is about, pointed the other way.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const promo = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "keep20", discountPercent: 20, scope: "all" },
      fakePromotions(),
    );
    if (!promo.ok) throw new Error(`promo creation failed: ${promo.reason}`);
    const first = await startBookingCheckout(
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
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    expect(first.checkout.appliedDiscountPercent).toBe(20);

    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!second.ok) throw new Error("second checkout failed");
    expect(second.reused).toBe(true);
    expect(second.checkout.id).toBe(first.checkout.id);
  });

  it("re-mints with a different idempotency key and never releases the seat", async () => {
    // Two invariants the re-mint must not break. The key first: a re-mint is a
    // *different* attempt, so it mints its own intent and carries its own key —
    // reusing the stale one would make Stripe replay the very session whose
    // price is wrong (CR-005). And seats-before-money: the bookings were
    // committed before any of this ran, so retiring a session touches no seat.
    const { db, shop, reef, bookingIds } = await checkoutContext({ fresh: true });
    const seen = recordingCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );
    if (!first.ok) throw new Error("first checkout failed");

    await reprice(db, shop.id, reef, { priceCents: 21_000 });
    advanceClock();
    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      seen.provider,
    );
    if (!second.ok) throw new Error("second checkout failed");

    expect(seen.requests).toHaveLength(2);
    expect(seen.requests[0]?.idempotencyKey).not.toBe(seen.requests[1]?.idempotencyKey);
    expect(seen.requests[1]?.lineItems[0]?.unitAmountCents).toBe(21_000);
    // Both seats are still on the boat, still active, still linked to a
    // checkout — the fresh one.
    const roster = await getTripRoster(db, shop.id, reef.id);
    expect(roster.filter((row) => bookingIds.includes(row.booking.id))).toHaveLength(2);
    for (const bookingId of bookingIds) {
      expect((await getLatestCheckoutForBooking(db, shop.id, bookingId))?.id).toBe(
        second.checkout.id,
      );
    }
  });

  it("keeps the stale session payable-nowhere when Stripe refuses the re-mint", async () => {
    // Seats-before-money on the failure path. Stripe is down, so there is no
    // fresh session to hand over — the diver degrades to pay-later, exactly as
    // a first-time failure does. The stale session stays retired rather than
    // being handed back as a consolation: it is retired precisely *because* its
    // figure is wrong, and a Stripe outage does not make it right again.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout(),
    );
    if (!first.ok) throw new Error("first checkout failed");
    await reprice(db, shop.id, reef, { priceCents: 21_000 });

    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      fakeCheckout({
        async createCheckoutSession() {
          return { status: "failed" };
        },
      }),
    );
    expect(second).toEqual({ ok: false, reason: "checkout_unavailable" });
    expect(await checkoutStatus(db, first.checkout.id)).toBe("expired");
    // The seats are untouched and simply unpaid — the whole point of
    // seats-before-money (docs ADR 20260721-checkout-at-booking).
    const roster = await getTripRoster(db, shop.id, reef.id);
    expect(roster.filter((row) => bookingIds.includes(row.booking.id))).toHaveLength(2);
    for (const bookingId of bookingIds) {
      expect(await getBookingPayment(db, shop.id, bookingId)).toBeNull();
    }
  });

  it("never retires a session that already settled", async () => {
    // The guard only ever looks at `pending` rows. A completed checkout is
    // evidence of money that moved; a price change afterwards must not touch it.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    await markCheckoutPaidBySessionId(db, { stripeSessionId: first.checkout.stripeSessionId });

    await reprice(db, shop.id, reef, { priceCents: 21_000 });
    await startBookingCheckout(db, startInput(shop.id, reef.id, bookingIds), provider);

    expect(await checkoutStatus(db, first.checkout.id)).toBe("completed");
    expect((await getBookingPayment(db, shop.id, bookingIds[0]))?.amountCents).toBe(
      REEF_PRICE_CENTS,
    );
  });

  it("starts a fresh session once the previous one expired", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    await markCheckoutExpiredBySessionId(db, first.checkout.stripeSessionId);
    const second = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, bookingIds),
      provider,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.reused).toBe(false);
    expect(second.checkout.id).not.toBe(first.checkout.id);
  });
});
