import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { settlePackageCoverage } from "@/db/bookings/bookings/packages";
import { startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createDivePackage, grantPackageEntitlements } from "@/db/money/dive-packages";
import { createShopPromoCode } from "@/db/money/shop-promos";
import { bookings, orders, tripsWithDeleted } from "@/db/schema";
import { setShopPassThroughFee } from "@/db/shop-setup/shops";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakePromotions, recordingCheckout } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";

const ctx = fileScopedShopContext();
const checkoutContext = checkoutContextFor(ctx);

async function shopCode(
  code: string,
  discount: { discountPercent: number } | { discountAmountCents: number },
) {
  const created = await createShopPromoCode(
    ctx.db,
    { shopId: ctx.shop.id, code, scope: "all", ...discount },
    fakePromotions(),
  );
  if (!created.ok) throw new Error(created.reason);
  const { id, discountPercent, discountAmountCents, stripePromotionCodeId } = created.promo;
  return {
    promotionCode: stripePromotionCodeId ?? undefined,
    shopPromo: { id, code, discountPercent, discountAmountCents },
  };
}

describe("a promotion code on a checkout", () => {
  it("passes on a code the shop's own list does not know, and records no discount", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const stripe = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      { ...startInput(shop.id, reef.id, bookingIds), promotionCode: "promo_unlisted" },
      stripe.provider,
    );
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(stripe.requests[0]?.promotionCode).toBe("promo_unlisted");
    expect(outcome.checkout).toMatchObject({
      promoCode: null,
      appliedDiscountPercent: null,
      appliedDiscountCents: null,
      discountOffCents: null,
    });
  });

  it("opens a new page when the amount off changed, and keeps the old one when it did not", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const { provider } = recordingCheckout();
    const start = (promo: Awaited<ReturnType<typeof shopCode>>) =>
      startBookingCheckout(
        db,
        { ...startInput(shop.id, reef.id, bookingIds), ...promo },
        provider,
        fakePromotions(),
      );
    const twenty = await shopCode("TWENTYOFF", { discountAmountCents: 2_000 });
    const thirty = await shopCode("THIRTYOFF", { discountAmountCents: 3_000 });
    expect(await start(twenty)).toMatchObject({ ok: true, reused: false });
    expect(await start(twenty)).toMatchObject({ ok: true, reused: true });
    expect(await start(thirty)).toMatchObject({
      ok: true,
      reused: false,
      checkout: { appliedDiscountCents: 3_000 },
    });
  });

  it.each([
    ["a percent", { discountPercent: 20 }],
    ["an amount", { discountAmountCents: 2_000 }],
  ])("never reaches Stripe when all there is to pay is the park fee: %s", async (_, off) => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
    await db
      .update(tripsWithDeleted)
      .set({ priceCents: null })
      .where(eq(tripsWithDeleted.id, reef.id));
    const stripe = recordingCheckout();
    const outcome = await startBookingCheckout(
      db,
      { ...startInput(shop.id, reef.id, bookingIds), ...(await shopCode("FEEONLY", off)) },
      stripe.provider,
      fakePromotions(),
    );
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.checkout).toMatchObject({
      totalCents: 3_000,
      dealId: null,
      promoCode: null,
      appliedDiscountPercent: null,
      appliedDiscountCents: null,
      discountOffCents: null,
    });
    expect(stripe.requests[0]?.promotionCode).toBeUndefined();
    expect(stripe.requests[0]?.promotionCouponId).toBeUndefined();
  });
});

describe("a party whose dives are all prepaid", () => {
  it("is asked for nothing, whatever its payment line says", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const seatId = bookingIds[0];
    const [seat] = await db.select().from(bookings).where(eq(bookings.id, seatId));
    if (!seat) throw new Error("seat missing");
    const sold = await createDivePackage(db, {
      shopId: shop.id,
      name: "Prepaid dives",
      diveCount: reef.plannedDives,
      priceCents: 20_000,
      scope: "fun_dives",
      validUntil: null,
    });
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: seat.personId,
        createdByPersonId: seat.personId,
        description: "Package",
        status: "paid",
        paidAt: nowDate(),
        totalCents: 20_000,
        amountPaidCents: 20_000,
        currency: "usd",
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_prepaid",
        stripeInvoiceId: "in_prepaid",
      })
      .returning();
    if (!sold || !order) throw new Error("package setup returned no row");
    await grantPackageEntitlements(db, {
      shopId: shop.id,
      packageId: sold.id,
      personId: seat.personId,
      orderId: order.id,
      diveCount: reef.plannedDives,
      validUntil: null,
    });
    await settlePackageCoverage(db, {
      shopId: shop.id,
      personId: seat.personId,
      bookingId: seatId,
      identityUnconfirmed: false,
      trip: reef,
      participantType: "diver",
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatId,
      status: "unpaid",
      amountCents: null,
      currency: "usd",
    });

    const stripe = recordingCheckout();
    expect(
      await startBookingCheckout(db, startInput(shop.id, reef.id, [seatId]), stripe.provider),
    ).toEqual({ ok: false, reason: "already_paid" });
    expect(stripe.requests).toEqual([]);
  });
});
