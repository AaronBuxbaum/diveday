import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDivePackage, grantPackageEntitlements } from "@/db/money/dive-packages";
import { getBookingPayment } from "@/db/money/payments";
import { upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { bookingPayments, bookings, orders } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { releasePackageCoverageForBooking, settlePackageCoverage } from "./packages";

const fileCtx = fileScopedShopContext();
const TRIP = { courseId: null, plannedDives: 2, isRehearsal: false };

async function seatWithPackageDives(diveCount: number) {
  const { db, shop } = fileCtx;
  const [booking] = await db
    .select({ id: bookings.id, personId: bookings.personId })
    .from(bookings)
    .leftJoin(bookingPayments, eq(bookingPayments.bookingId, bookings.id))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        eq(bookings.status, "booked"),
        isNull(bookingPayments.bookingId),
      ),
    )
    .orderBy(bookings.id)
    .limit(1);
  if (!booking) throw new Error("seed has no unpaid seat");
  await upsertShopStripeAccount(db, shop.id, "acct_packages");
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.id,
      personId: booking.personId,
      createdByPersonId: booking.personId,
      description: "Package",
      status: "paid",
      paidAt: nowDate(),
      totalCents: 20_000,
      amountPaidCents: 20_000,
      currency: "usd",
      stripeAccountId: "acct_packages",
      stripeCustomerId: "cus_packages",
      stripeInvoiceId: "in_packages",
    })
    .returning();
  const sold = await createDivePackage(db, {
    shopId: shop.id,
    name: "Seat payment dives",
    diveCount,
    priceCents: 20_000,
    scope: "fun_dives",
    validUntil: null,
  });
  if (!order || !sold) throw new Error("package setup returned no row");
  await grantPackageEntitlements(db, {
    shopId: shop.id,
    packageId: sold.id,
    personId: booking.personId,
    orderId: order.id,
    diveCount,
    validUntil: null,
  });
  const settle = () =>
    settlePackageCoverage(db, {
      shopId: shop.id,
      personId: booking.personId,
      bookingId: booking.id,
      identityUnconfirmed: false,
      trip: TRIP,
      participantType: "diver",
    });
  const payment = () => getBookingPayment(db, shop.id, booking.id);
  return { db, shop, booking, settle, payment };
}

describe("a seat covered by package dives", () => {
  it("reads as paid by the package, for no money, and unpaid once the dives go back", async () => {
    const { db, shop, booking, settle, payment } = await seatWithPackageDives(2);
    const spent = await settle();
    expect(spent).toHaveLength(2);
    expect(await payment()).toMatchObject({
      status: "paid",
      amountCents: 0,
      provider: "dive_package",
      providerRef: spent[0]?.id,
    });

    await releasePackageCoverageForBooking(db, shop.id, booking.id);
    expect(await payment()).toMatchObject({ status: "unpaid", amountCents: null, provider: null });
  });

  it("leaves the money a diver paid beside a part-covering package where it is", async () => {
    const { db, shop, booking, settle, payment } = await seatWithPackageDives(1);
    expect(await settle()).toHaveLength(1);
    expect(await payment()).toBeFalsy();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: booking.id,
      status: "paid",
      amountCents: 6_000,
      currency: "usd",
    });
    const paid = await payment();

    expect(await releasePackageCoverageForBooking(db, shop.id, booking.id)).toHaveLength(1);
    expect(await payment()).toEqual(paid);
  });
});
