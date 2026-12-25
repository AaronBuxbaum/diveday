import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createShopPromoCode } from "@/db/money/shop-promos";
import { bookings, tripsWithDeleted } from "@/db/schema";
import { setShopPassThroughFee } from "@/db/shop-setup/shops";
import { fileScopedShopContext } from "@/test/db";
import { fakePromotions, recordingCheckout } from "@/test/fakes";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

it("quotes the first priced seat when the trip names no fare for a diver", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: null, snorkelerPriceCents: 6_000 })
    .where(eq(tripsWithDeleted.id, reef.id));
  await db
    .update(bookings)
    .set({ participantType: "snorkeler" })
    .where(eq(bookings.id, bookingIds[1]));
  const outcome = await startBookingCheckout(
    db,
    startInput(shop.id, reef.id, bookingIds),
    recordingCheckout().provider,
  );
  expect(outcome).toMatchObject({
    ok: true,
    checkout: { amountPerDiverCents: 6_000, totalCents: 6_000 },
  });
});

it("applies nothing for a promotion that carries no discount", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const created = await createShopPromoCode(
    db,
    { shopId: shop.id, code: "EMPTY", discountPercent: 20, scope: "all" },
    fakePromotions(),
  );
  if (!created.ok) throw new Error(created.reason);
  const stripe = recordingCheckout();
  const outcome = await startBookingCheckout(
    db,
    {
      ...startInput(shop.id, reef.id, bookingIds),
      promotionCode: "promo_empty",
      shopPromo: { id: created.promo.id, code: "EMPTY" },
    },
    stripe.provider,
    fakePromotions(),
  );
  expect(outcome).toMatchObject({
    ok: true,
    checkout: { promoCode: null, appliedDiscountPercent: null, appliedDiscountCents: null },
  });
});

it("says so in the log when the discount could not be kept off the park fee", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  await setShopPassThroughFee(db, shop.id, { name: "Park fee", amountCents: 1_500 });
  const created = await createShopPromoCode(
    db,
    { shopId: shop.id, code: "TWENTY", discountPercent: 20, scope: "all" },
    fakePromotions(),
  );
  if (!created.ok) throw new Error(created.reason);
  const { id, code, discountPercent, stripePromotionCodeId } = created.promo;
  const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  const stripe = recordingCheckout();
  const outcome = await startBookingCheckout(
    db,
    {
      ...startInput(shop.id, reef.id, bookingIds),
      promotionCode: stripePromotionCodeId ?? undefined,
      shopPromo: { id, code, discountPercent },
    },
    stripe.provider,
    fakePromotions({ createSessionDiscount: async () => ({ status: "failed" }) }),
  );
  const logged = warned.mock.calls.map(([line]) => String(line));
  warned.mockRestore();
  expect(outcome).toMatchObject({ ok: true });
  expect(stripe.requests[0]?.promotionCouponId).toBeUndefined();
  expect(logged).toContainEqual(
    expect.stringContaining("checkout.pass_through_discount_unavailable"),
  );
});
