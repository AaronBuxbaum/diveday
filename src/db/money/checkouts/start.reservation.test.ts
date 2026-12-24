import { inArray, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createShopPromoCode } from "@/db/money/shop-promos";
import { bookings } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakePromotions, recordingCheckout } from "@/test/fakes";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

it("opens no page on a capped code when the use could not be held", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const created = await createShopPromoCode(
    db,
    { shopId: shop.id, code: "ONCE", discountPercent: 20, scope: "all", maxRedemptions: 5 },
    fakePromotions(),
  );
  if (!created.ok) throw new Error(created.reason);
  const { id, code, discountPercent, stripePromotionCodeId } = created.promo;
  await db.execute(
    sql`create function pg_temp.lose_reservation() returns trigger language plpgsql as 'begin return null; end'`,
  );
  await db.execute(
    sql`create trigger lose_reservation before update of deal_id on payment_operation_intents for each row execute function pg_temp.lose_reservation()`,
  );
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
