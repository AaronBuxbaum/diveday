import { eq, inArray } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createShopPromoCode } from "@/db/money/shop-promos";
import { bookings, paymentOperationIntents } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakePromotions, recordingCheckout } from "@/test/fakes";

vi.mock("@/db/money/promo-caps", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/money/promo-caps")>();
  return {
    ...actual,
    reserveDiscountUse: async (...args: Parameters<typeof actual.reserveDiscountUse>) => {
      const [db, { intentId }] = args;
      await db
        .update(paymentOperationIntents)
        .set({ status: "failed" })
        .where(eq(paymentOperationIntents.id, intentId));
      return actual.reserveDiscountUse(...args);
    },
  };
});

const checkoutContext = checkoutContextFor(fileScopedShopContext());

it("opens no page on a capped code when its attempt was closed before the use was held", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const created = await createShopPromoCode(
    db,
    { shopId: shop.id, code: "ONCE", discountPercent: 20, scope: "all", maxRedemptions: 5 },
    fakePromotions(),
  );
  if (!created.ok) throw new Error(created.reason);
  const { id, code, discountPercent, stripePromotionCodeId } = created.promo;
  const stripe = recordingCheckout();

  expect(
    await startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, bookingIds),
        promotionCode: stripePromotionCodeId ?? undefined,
        shopPromo: { id, code, discountPercent },
      },
      stripe.provider,
    ),
  ).toEqual({ ok: false, reason: "checkout_unavailable" });

  expect(stripe.requests).toEqual([]);
  const seats = await db.select().from(bookings).where(inArray(bookings.id, bookingIds));
  expect(seats.map((seat) => seat.pendingCheckoutIntentId)).toEqual([null, null]);
});
