import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { markCheckoutPaidBySessionId } from "@/db/money/checkouts/settle";
import { startBookingCheckout } from "@/db/money/checkouts/start";
import { startPaymentOperation } from "@/db/money/payment-operations";
import { discountCapReached, reserveDiscountUse } from "@/db/money/promo-caps";
import {
  createShopPromoCode,
  deleteShopPromoCode,
  getRedeemableShopPromo,
  getShopPromoByCode,
  getShopPromoCodeById,
  retryShopPromoCode,
  setShopPromoEnabled,
  shopPromoOutcomes,
  tripMayTakeACode,
} from "@/db/money/shop-promos";
import { deals, shops } from "@/db/schema";
import { fakeCheckout, fakePromotions } from "@/test/fakes";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { connect, PRICE } from "./money-rows";

const CODE = "SWEPTREEF";

async function payWithCode(db: AppDb, a: ShopA, promoId: string) {
  const diver = await insertPerson(db, a.shopId, { fullName: "Code Diver" });
  const trip = await insertTrip(db, a.shopId, { priceCents: PRICE });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  const started = await startBookingCheckout(
    db,
    {
      shopId: a.shopId,
      tripId: trip.id,
      bookingIds: [booking.id],
      customerEmail: "code-diver@example.com",
      successUrl: "https://example.com/done",
      cancelUrl: "https://example.com/back",
      describeLine: () => "Reef dive",
      promotionCode: "promo_swept",
      shopPromo: { id: promoId, code: CODE, discountPercent: 10 },
    },
    fakeCheckout(),
    fakePromotions(),
  );
  if (!started.ok) throw new Error(`no checkout with a code (${started.reason})`);
  await markCheckoutPaidBySessionId(db, { stripeSessionId: started.checkout.stripeSessionId });
}

async function promoCodes(db: AppDb, a: ShopA) {
  await connect(db, a);
  await db.update(shops).set({ promoCodesEnabled: true }).where(eq(shops.id, a.shopId));
  const written = await db
    .insert(deals)
    .values(
      [
        { code: CODE, status: "active" as const, stripePromotionCodeId: "promo_swept" },
        { code: "SWEPTFAILED", status: "failed" as const },
      ].map((deal) => ({
        ...deal,
        shopId: a.shopId,
        discountPercent: 10,
        maxRedemptions: 5,
      })),
    )
    .returning({ id: deals.id });
  const [liveId, failedId] = written.map((row) => row.id);
  if (!liveId || !failedId) throw new Error("no codes were written");
  await payWithCode(db, a, liveId);
  const intent = await startPaymentOperation(db, {
    shopId: a.shopId,
    kind: "checkout_session",
    bookingId: a.bookingId,
  });
  return { liveId, failedId, intentId: intent.id };
}

export const MONEY_PROMO_SCENES: readonly Scene[] = [
  scene(promoCodes, ({ shopId, staffId, now }, codes) => [
    call(
      createShopPromoCode,
      { shopId, code: "SWEPTNEW", discountPercent: 5, scope: "all", createdByPersonId: staffId },
      fakePromotions(),
    ),
    call(getShopPromoCodeById, shopId, codes.liveId),
    call(getShopPromoByCode, shopId, CODE),
    call(getRedeemableShopPromo, { shopId, code: CODE, kind: "trip", now }),
    call(shopPromoOutcomes, shopId, [codes.liveId]),
    call(discountCapReached, { shopId, source: "shop", promoId: codes.liveId, now }),
    call(reserveDiscountUse, {
      shopId,
      source: "shop",
      promoId: codes.liveId,
      intentId: codes.intentId,
      now,
    }),
    call(setShopPromoEnabled, shopId, codes.liveId, false),
    call(retryShopPromoCode, shopId, codes.failedId, fakePromotions()),
    call(deleteShopPromoCode, shopId, codes.failedId),
  ]),
  scene(
    (db, a) =>
      db
        .update(shops)
        .set({ promoCodesEnabled: false, lastMinuteListEnabled: false })
        .where(eq(shops.id, a.shopId)),
    ({ shopId, now }, _arranged, a) => [call(tripMayTakeACode, { shopId, tripId: a.tripId, now })],
  ),
];
