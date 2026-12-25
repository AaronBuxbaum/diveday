import { expect, it } from "vitest";
import { startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createShopPromoCode } from "@/db/money/shop-promos";
import { fileScopedShopContext } from "@/test/db";
import { fakePromotions, recordingCheckout } from "@/test/fakes";
import { stillQuotesCurrentCharge } from "./reprice";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

it("keeps an open page only while the amount off is the one it was opened with", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const created = await createShopPromoCode(
    db,
    { shopId: shop.id, code: "TWENTYOFF", scope: "all", discountAmountCents: 2_000 },
    fakePromotions(),
  );
  if (!created.ok) throw new Error(created.reason);
  const { id, code, discountPercent, discountAmountCents, stripePromotionCodeId } = created.promo;
  const start = await startBookingCheckout(
    db,
    {
      ...startInput(shop.id, reef.id, bookingIds),
      promotionCode: stripePromotionCodeId ?? undefined,
      shopPromo: { id, code, discountPercent, discountAmountCents },
    },
    recordingCheckout().provider,
    fakePromotions(),
  );
  if (!start.ok) throw new Error(start.reason);

  const quotes = (promo?: {
    appliedDiscountPercent: number | null;
    appliedDiscountCents: number | null;
  }) => stillQuotesCurrentCharge(start.checkout, { ...start.checkout, promo });
  expect(quotes({ appliedDiscountPercent: null, appliedDiscountCents: 2_000 })).toBe(true);
  expect(quotes({ appliedDiscountPercent: null, appliedDiscountCents: 3_000 })).toBe(false);
  expect(quotes({ appliedDiscountPercent: 20, appliedDiscountCents: 2_000 })).toBe(false);
  expect(quotes()).toBe(true);
});
