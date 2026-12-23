import { expect, it } from "vitest";
import { setBookingPayment } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import { unsupportedTripCreditSource } from "./sources";

const ctx = fileScopedShopContext();

it("refuses credit on a seat other money has touched, and on no other", async () => {
  const { db, shop, booking } = await tripCreditTestFixture(ctx.db, ctx.shop);
  const refused = async () => {
    const source = unsupportedTripCreditSource(shop.id, booking.id);
    const rows = await db.select({ id: bookings.id }).from(bookings).where(source).limit(1);
    return rows.length === 1;
  };
  expect(await refused()).toBe(false);
  await setBookingPayment(db, {
    shopId: shop.id,
    bookingId: booking.id,
    status: "deposit_paid",
    amountCents: 1,
    currency: "usd",
  });
  expect(await refused()).toBe(true);
});
