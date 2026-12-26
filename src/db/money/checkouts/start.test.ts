import { desc, eq, inArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createShopPromoCode } from "@/db/money/shop-promos";
import { bookings, paymentOperationIntents, shopStripeAccounts } from "@/db/schema";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout, fakePromotions, recordingCheckout } from "@/test/fakes";
import { claimCheckoutAttempt } from "./open";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

it("reaches neither Stripe nor the seats while another attempt holds them", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const other = await claimCheckoutAttempt(
    db,
    { shopId: shop.id, tripId: reef.id, bookingIds },
    async () => true,
  );
  if (!other.ok) throw new Error(other.reason);

  const stripe = recordingCheckout();
  expect(
    await startBookingCheckout(db, startInput(shop.id, reef.id, bookingIds), stripe.provider),
  ).toEqual({ ok: false, reason: "checkout_unavailable" });

  expect(stripe.requests).toEqual([]);
  const seats = await db
    .select({ claim: bookings.pendingCheckoutIntentId })
    .from(bookings)
    .where(inArray(bookings.id, bookingIds));
  expect(seats.map((seat) => seat.claim)).toEqual([other.intentId, other.intentId]);
});

it("never starts a checkout on an account Stripe does not let charge", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  await db
    .update(shopStripeAccounts)
    .set({ chargesEnabled: false })
    .where(eq(shopStripeAccounts.shopId, shop.id));

  const stripe = recordingCheckout();
  expect(
    await startBookingCheckout(db, startInput(shop.id, reef.id, bookingIds), stripe.provider),
  ).toEqual({ ok: false, reason: "not_connected" });
  expect(stripe.requests).toEqual([]);
});

it("puts an attempt refused for a used-up code on record as failed", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const created = await createShopPromoCode(
    db,
    { shopId: shop.id, code: "ONCE", discountPercent: 20, scope: "all", maxRedemptions: 1 },
    fakePromotions(),
  );
  if (!created.ok) throw new Error(created.reason);
  const { id, code, discountPercent, stripePromotionCodeId } = created.promo;
  const start = (seats: string[]) =>
    startBookingCheckout(
      db,
      {
        ...startInput(shop.id, reef.id, seats),
        promotionCode: stripePromotionCodeId ?? undefined,
        shopPromo: { id, code, discountPercent },
      },
      fakeCheckout(),
    );
  const [first, second] = bookingIds;
  const used = await start([first]);
  if (!used.ok) throw new Error(used.reason);
  await markCheckoutPaidBySessionId(db, { stripeSessionId: used.checkout.stripeSessionId });
  advanceClock();

  expect(await start([second])).toEqual({ ok: false, reason: "promo_used_up" });
  const [latest] = await db
    .select()
    .from(paymentOperationIntents)
    .where(eq(paymentOperationIntents.tripId, reef.id))
    .orderBy(desc(paymentOperationIntents.startedAt))
    .limit(1);
  expect(latest).toMatchObject({
    status: "failed",
    errorMessage: "promotion redemption cap reached",
  });
});
