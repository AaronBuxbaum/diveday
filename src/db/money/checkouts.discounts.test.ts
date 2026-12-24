import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { askAnytime } from "@/db/bookings/interest-anytime";
import { createBookingParty } from "@/db/bookings/bookings";
import { boats, bookings, checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import { setShopPassThroughFee } from "@/db/shop-setup/shops";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { getActiveTripPromoByCode } from "@/features/money/trip-promos";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { sendDeal } from "@/test/deal";
import { fakeCheckout, fakePromotions, recordingCheckout } from "@/test/fakes";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "./checkouts";
import { checkoutContextFor, startInput } from "./checkouts.test-support";
import { getBookingPayment } from "./payments";
import { createShopPromoCode } from "./shop-promos";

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

/**
 * **A fixed-amount code: "$20 off", once per booking, never below zero.**
 *
 * One Stripe Checkout session pays for a whole party, and an `amount_off`
 * coupon comes off that session's total once. So a party of two with "$20
 * off" pays $20 less in all, not $40 — the rule `PromoDiscount` states and
 * the staff form says beside the box ("once per booking").
 */
describe("a fixed-amount promotion", () => {
  async function amountCode(
    db: Awaited<ReturnType<typeof seededShopContext>>["db"],
    shopId: string,
    code: string,
    amountCents: number,
  ) {
    const created = await createShopPromoCode(
      db,
      { shopId, code, discountAmountCents: amountCents, scope: "all" },
      fakePromotions(),
    );
    if (!created.ok) throw new Error(`promo creation failed: ${created.reason}`);
    return created.promo;
  }

  function withPromo(
    base: ReturnType<typeof startInput>,
    promo: Awaited<ReturnType<typeof amountCode>>,
  ) {
    return {
      ...base,
      promotionCode: promo.stripePromotionCodeId ?? undefined,
      shopPromo: {
        id: promo.id,
        code: promo.code,
        discountPercent: promo.discountPercent,
        discountAmountCents: promo.discountAmountCents,
      },
    };
  }

  it("comes off the party's whole checkout once, not once per diver", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const promo = await amountCode(db, shop.id, "TWENTY", 2_000);
    expect(promo.discountPercent).toBeNull();

    const start = await startBookingCheckout(
      db,
      withPromo(startInput(shop.id, reef.id, bookingIds), promo),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    // Two divers at $180: the snapshot is $20, the amount the session loses.
    expect(start.checkout.totalCents).toBe(36_000);
    expect(start.checkout.appliedDiscountCents).toBe(2_000);
    expect(start.checkout.appliedDiscountPercent).toBeNull();

    // With no settled figure from Stripe, the party is recorded net of the
    // $20, split by each diver's ask — $340 in all, never $320.
    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });
    const recorded = await Promise.all(
      bookingIds.map(
        async (bookingId) => (await getBookingPayment(db, shop.id, bookingId))?.amountCents ?? 0,
      ),
    );
    expect(recorded).toEqual([17_000, 17_000]);
  });

  it("never takes the booking below zero: $500 off a $360 party snapshots $360", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const promo = await amountCode(db, shop.id, "BIGONE", 50_000);

    const start = await startBookingCheckout(
      db,
      withPromo(startInput(shop.id, reef.id, bookingIds), promo),
      fakeCheckout(),
    );
    if (!start.ok) throw new Error("checkout start failed");
    expect(start.checkout.appliedDiscountCents).toBe(36_000);

    await markCheckoutPaidBySessionId(db, { stripeSessionId: start.checkout.stripeSessionId });
    for (const bookingId of bookingIds) {
      expect((await getBookingPayment(db, shop.id, bookingId))?.amountCents).toBe(0);
    }
  });

  it("keeps the pass-through fee whole, taking the amount off the shop's own lines only", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const promo = await amountCode(db, shop.id, "PARKSAFE", 50_000);
    const seen = recordingCheckout();

    const outcome = await startBookingCheckout(
      db,
      withPromo(startInput(shop.id, reef.id, bookingIds), promo),
      seen.provider,
      fakePromotions({
        async createSessionDiscount(request) {
          // $500 asked, $360 of seats to take it from: the two $15 park fees
          // are not the shop's to discount.
          expect(request.amountOffCents).toBe(36_000);
          return { status: "created", stripeCouponId: "coupon_session" };
        },
      }),
    );
    if (!outcome.ok) throw new Error("checkout start failed");
    expect(outcome.checkout.appliedDiscountCents).toBe(36_000);
    expect(seen.requests[0]?.promotionCouponId).toBe("coupon_session");
  });

  it("re-mints a pending session when the diver's code changes from a percent to an amount", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const percent = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "TENPC", discountPercent: 10, scope: "all" },
      fakePromotions(),
    );
    if (!percent.ok) throw new Error("percent promo failed");
    const amount = await amountCode(db, shop.id, "TENOFF", 1_000);
    const provider = fakeCheckout();

    const first = await startBookingCheckout(
      db,
      withPromo(startInput(shop.id, reef.id, bookingIds), percent.promo),
      provider,
    );
    if (!first.ok) throw new Error("first checkout failed");
    const second = await startBookingCheckout(
      db,
      withPromo(startInput(shop.id, reef.id, bookingIds), amount),
      provider,
    );
    if (!second.ok) throw new Error("second checkout failed");
    expect(second.reused).toBe(false);
    expect(second.checkout.appliedDiscountCents).toBe(1_000);
  });

  it("is refused by the table when a row claims both a percent and an amount", async () => {
    // Its own database: the first refusal aborts the transaction it runs in, and
    // inside the shared one the second insert would fail for that reason instead.
    const { db, shop } = await seededShopContext();
    const { deals } = await import("@/db/schema");
    await expect(
      db.insert(deals).values({
        shopId: shop.id,
        code: "BOTH",
        discountPercent: 10,
        discountAmountCents: 1_000,
        scope: "all",
      }),
    ).rejects.toThrow();
    await expect(
      db.insert(deals).values({ shopId: shop.id, code: "NEITHER", scope: "all" }),
    ).rejects.toThrow();
  });
});

/**
 * Layer-7 security review. With a pass-through fee, the discount reaches Stripe
 * as a one-off coupon that counts against no `max_redemptions`, so a capped
 * code would be unlimited on exactly the trips that carry a park fee. The cap
 * is held locally on that path instead.
 */
describe("a capped discount on the pass-through path", () => {
  async function party(
    db: Awaited<ReturnType<typeof seededShopContext>>["db"],
    shopId: string,
    tripId: string,
    name: string,
  ) {
    const made = await createBookingParty(db, [
      {
        actor: "staff",
        shopId,
        tripId,
        fullName: name,
        email: `${name.toLowerCase().replace(/\s+/g, ".")}@example.com`,
      },
    ]);
    if (!made.ok) throw new Error(`party booking failed: ${made.reason}`);
    return made.bookings.map((b) => b.bookingId);
  }

  it("refuses the checkout one past a shop code's cap", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const created = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "ONCE", discountPercent: 20, scope: "all", maxRedemptions: 1 },
      fakePromotions(),
    );
    if (!created.ok) throw new Error(`promo creation failed: ${created.reason}`);
    const withCode = (ids: string[]) => ({
      ...startInput(shop.id, reef.id, ids),
      promotionCode: created.promo.stripePromotionCodeId ?? undefined,
      shopPromo: {
        id: created.promo.id,
        code: created.promo.code,
        discountPercent: created.promo.discountPercent,
      },
    });

    const first = await startBookingCheckout(db, withCode(bookingIds), fakeCheckout());
    if (!first.ok) throw new Error(`first checkout refused: ${first.reason}`);
    await markCheckoutPaidBySessionId(db, { stripeSessionId: first.checkout.stripeSessionId });

    const later = await party(db, shop.id, reef.id, "Cap Plusone");
    expect(await startBookingCheckout(db, withCode(later), fakeCheckout())).toEqual({
      ok: false,
      reason: "promo_used_up",
    });
    // The refused attempt leaves the seat free to pay another way.
    const [seat] = await db
      .select({ claim: bookings.pendingCheckoutIntentId })
      .from(bookings)
      .where(eq(bookings.id, later[0] ?? ""));
    expect(seat?.claim).toBeNull();
  });

  it("holds the last use for a session still open, not only for a paid one", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const created = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "ONEOPEN", discountPercent: 20, scope: "all", maxRedemptions: 1 },
      fakePromotions(),
    );
    if (!created.ok) throw new Error(`promo creation failed: ${created.reason}`);
    const withCode = (ids: string[]) => ({
      ...startInput(shop.id, reef.id, ids),
      promotionCode: created.promo.stripePromotionCodeId ?? undefined,
      shopPromo: {
        id: created.promo.id,
        code: created.promo.code,
        discountPercent: created.promo.discountPercent,
      },
    });
    const first = await startBookingCheckout(db, withCode(bookingIds), fakeCheckout());
    expect(first.ok).toBe(true);
    const later = await party(db, shop.id, reef.id, "Open Holder");
    const second = await startBookingCheckout(db, withCode(later), fakeCheckout());
    expect(second.ok).toBe(false);
  });

  it("still refuses a code used up on the fee path after the fee comes off", async () => {
    // Layer-7 final review: uses spent through the one-off coupon are invisible
    // to Stripe's `max_redemptions`, so with the fee gone Stripe would grant
    // the whole cap again. The local ledger decides on every path.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const created = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "FIRSTONE", discountPercent: 20, scope: "all", maxRedemptions: 1 },
      fakePromotions(),
    );
    if (!created.ok) throw new Error(`promo creation failed: ${created.reason}`);
    const withCode = (ids: string[]) => ({
      ...startInput(shop.id, reef.id, ids),
      promotionCode: created.promo.stripePromotionCodeId ?? undefined,
      shopPromo: {
        id: created.promo.id,
        code: created.promo.code,
        discountPercent: created.promo.discountPercent,
      },
    });
    const seen = recordingCheckout();
    const first = await startBookingCheckout(
      db,
      withCode(bookingIds),
      seen.provider,
      fakePromotions(),
    );
    if (!first.ok) throw new Error(`first checkout refused: ${first.reason}`);
    // Spent through the one-off coupon: Stripe's own count of the code stays at zero.
    expect(seen.requests[0]?.promotionCouponId).toBeDefined();
    await markCheckoutPaidBySessionId(db, { stripeSessionId: first.checkout.stripeSessionId });

    await setShopPassThroughFee(db, shop.id, null);
    const later = await party(db, shop.id, reef.id, "After The Fee");
    expect(await startBookingCheckout(db, withCode(later), seen.provider)).toEqual({
      ok: false,
      reason: "promo_used_up",
    });
    expect(seen.requests).toHaveLength(1);
  });

  it("still hands Stripe the code itself when there is no fee, while uses remain", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const created = await createShopPromoCode(
      db,
      { shopId: shop.id, code: "NOFEE", discountPercent: 20, scope: "all", maxRedemptions: 2 },
      fakePromotions(),
    );
    if (!created.ok) throw new Error(`promo creation failed: ${created.reason}`);
    const seen = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        promotionCode: created.promo.stripePromotionCodeId ?? undefined,
        shopPromo: {
          id: created.promo.id,
          code: created.promo.code,
          discountPercent: created.promo.discountPercent,
        },
      },
      seen.provider,
    );
    expect(outcome.ok).toBe(true);
    expect(seen.requests[0]?.promotionCode).toBe(created.promo.stripePromotionCodeId);
    expect(seen.requests[0]?.promotionCouponId).toBeUndefined();
  });

  it("refuses a trip deal's checkout once the seats open when it went out are taken", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const counted = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find(
      (t) => t.id === reef.id,
    );
    if (!counted) throw new Error("reef missing");
    // One open seat when the deal goes out, so Stripe's cap is one.
    await db
      .update(tripsWithDeleted)
      .set({ capacity: counted.booked + 1 })
      .where(eq(tripsWithDeleted.id, reef.id));
    const deal = await sentTripDeal(db, shop.id, reef.id, 25);
    const withDeal = (ids: string[]) => ({
      ...startInput(shop.id, reef.id, ids),
      promotionCode: deal.stripePromotionCodeId ?? undefined,
      tripPromo: { id: deal.id, code: deal.code, discountPercent: deal.discountPercent },
    });

    const first = await startBookingCheckout(db, withDeal(bookingIds), fakeCheckout());
    if (!first.ok) throw new Error(`first checkout refused: ${first.reason}`);
    await markCheckoutPaidBySessionId(db, { stripeSessionId: first.checkout.stripeSessionId });

    const later = await party(db, shop.id, reef.id, "Deal Plusone");
    expect(await startBookingCheckout(db, withDeal(later), fakeCheckout())).toEqual({
      ok: false,
      reason: "promo_used_up",
    });
  });

  async function cappedCode(
    db: Awaited<ReturnType<typeof seededShopContext>>["db"],
    shopId: string,
    code: string,
    maxRedemptions: number | null,
  ) {
    const created = await createShopPromoCode(
      db,
      { shopId, code, discountPercent: 20, scope: "all", maxRedemptions },
      fakePromotions(),
    );
    if (!created.ok) throw new Error(`promo creation failed: ${created.reason}`);
    return (base: ReturnType<typeof startInput>) => ({
      ...base,
      promotionCode: created.promo.stripePromotionCodeId ?? undefined,
      shopPromo: {
        id: created.promo.id,
        code: created.promo.code,
        discountPercent: created.promo.discountPercent,
      },
    });
  }

  it("lets exactly one of two attempts at a code's last use reach Stripe", async () => {
    // Layer-7 re-review: the pending row was written only after two Stripe
    // round trips, so concurrent attempts could each count the same free use.
    const { db, shop, reef, bookingIds } = await checkoutContext({ fresh: true });
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const withCode = await cappedCode(db, shop.id, "LASTONE", 1);
    const other = await party(db, shop.id, reef.id, "Racing Second");
    const inner = fakeCheckout();
    let sessions = 0;
    const slow = fakeCheckout({
      async createCheckoutSession(request) {
        sessions += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return inner.createCheckoutSession(request);
      },
    });

    const outcomes = await Promise.all([
      startBookingCheckout(db, withCode(startInput(shop.id, reef.id, bookingIds)), slow),
      startBookingCheckout(db, withCode(startInput(shop.id, reef.id, other)), slow),
    ]);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([
      { ok: false, reason: "promo_used_up" },
    ]);
    expect(sessions).toBe(1);
  });

  it("gives a session spending a capped code half an hour, and an uncapped one Stripe's day", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const capped = await cappedCode(db, shop.id, "SHORT", 5);
    const uncapped = await cappedCode(db, shop.id, "LONG", null);
    const seen = recordingCheckout();

    const first = await startBookingCheckout(
      db,
      capped(startInput(shop.id, reef.id, bookingIds)),
      seen.provider,
    );
    if (!first.ok) throw new Error(`capped checkout refused: ${first.reason}`);
    expect(seen.requests[0]?.expiresAt?.getTime()).toBe(nowDate().getTime() + 31 * 60 * 1000);

    const other = await party(db, shop.id, reef.id, "Uncapped Diver");
    const second = await startBookingCheckout(
      db,
      uncapped(startInput(shop.id, reef.id, other)),
      seen.provider,
    );
    if (!second.ok) throw new Error(`uncapped checkout refused: ${second.reason}`);
    expect(seen.requests[1]?.expiresAt).toBeUndefined();
  });

  it("lets a diver retry with the code past their own earlier, unpaid page", async () => {
    // Layer-7 re-review: the diver's own pending session for a different party
    // held the last use against their retry for a day.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const withCode = await cappedCode(db, shop.id, "RETRY", 1);
    const provider = fakeCheckout();
    const first = await startBookingCheckout(
      db,
      withCode(startInput(shop.id, reef.id, bookingIds)),
      provider,
    );
    if (!first.ok) throw new Error(`first checkout refused: ${first.reason}`);

    // The same diver adds a friend and checks out the bigger party.
    const friend = await party(db, shop.id, reef.id, "Late Friend");
    const retry = await startBookingCheckout(
      db,
      withCode(startInput(shop.id, reef.id, [...bookingIds, ...friend])),
      provider,
    );
    expect(retry.ok).toBe(true);
    const [earlier] = await db
      .select({ status: checkoutsOfEitherPurpose.status })
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, first.checkout.id));
    expect(earlier?.status).toBe("expired");
  });

  it("holds a trip deal to the cap Stripe was given, even after the boat shrinks", async () => {
    // Give this demo departure room for the offer, then shrink the hull after
    // the deal is sent; its already-booked seats stay valid at checkout.
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    const counted = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find(
      (t) => t.id === reef.id,
    );
    if (!counted) throw new Error("reef missing");
    if (!reef.boatId) throw new Error("reef boat missing");
    await db.update(boats).set({ capacity: 18 }).where(eq(boats.id, reef.boatId));
    await db
      .update(tripsWithDeleted)
      .set({ capacity: counted.booked + 2 })
      .where(eq(tripsWithDeleted.id, reef.id));
    const deal = await sentTripDeal(db, shop.id, reef.id, 25);
    expect(deal.maxRedemptions).toBe(2);
    const later = await party(db, shop.id, reef.id, "Deal Second");
    await db.update(boats).set({ capacity: 17 }).where(eq(boats.id, reef.boatId));
    const withDeal = (ids: string[]) => ({
      ...startInput(shop.id, reef.id, ids),
      promotionCode: deal.stripePromotionCodeId ?? undefined,
      tripPromo: { id: deal.id, code: deal.code, discountPercent: deal.discountPercent },
    });
    const provider = fakeCheckout();

    const first = await startBookingCheckout(db, withDeal(bookingIds), provider);
    if (!first.ok) throw new Error(`first checkout refused: ${first.reason}`);
    await markCheckoutPaidBySessionId(db, { stripeSessionId: first.checkout.stripeSessionId });
    const second = await startBookingCheckout(db, withDeal(later), provider);
    expect(second.ok).toBe(true);
  });
});
