import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import { bookings } from "@/db/schema";
import { grantTripCredit, readTripCredit, redeemTripCredit } from "@/features/money/trip-credit";
import { fileScopedShopContext } from "@/test/db";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import {
  releaseTripCreditForBooking,
  resetReturnedTripCreditForReopenedBooking,
} from "./trip-credit-release";

const ctx = fileScopedShopContext();

async function seatPaidWithCredit() {
  const fixture = await tripCreditTestFixture(ctx.db, ctx.shop);
  const { db, shop, booking, diver, grant, redeem } = fixture;
  expect((await grantTripCredit(db, grant)).ok).toBe(true);
  expect((await redeemTripCredit(db, redeem)).ok).toBe(true);
  const payment = () => getBookingPayment(db, shop.id, booking.id);
  expect(await payment()).toMatchObject({ status: "paid", provider: "trip_credit" });
  const balance = async () => (await readTripCredit(db, shop.id, diver.id, "usd")).balanceCents;
  return { ...fixture, payment, balance };
}

describe("a seat paid with trip credit", () => {
  it("reads as unpaid with its credit returned once canceled, then as a plain unpaid seat when reopened", async () => {
    const { db, shop, booking, payment, balance } = await seatPaidWithCredit();
    const thisSeat = and(eq(bookings.shopId, shop.id), eq(bookings.id, booking.id));
    await db.update(bookings).set({ status: "cancelled" }).where(thisSeat);

    expect(await releaseTripCreditForBooking(db, shop.id, booking.id)).toEqual({
      returnedCents: 10_000,
      currentCreditReturned: true,
    });
    expect(await balance()).toBe(10_000);
    expect(await payment()).toMatchObject({
      status: "unpaid",
      amountCents: null,
      provider: "trip_credit_returned",
    });

    await db.update(bookings).set({ status: "booked" }).where(thisSeat);
    await resetReturnedTripCreditForReopenedBooking(db, shop.id, booking.id);
    expect(await payment()).toMatchObject({ status: "unpaid", provider: null, providerRef: null });
  });

  it("names the credit that pays for the seat now, not one returned earlier", async () => {
    const { db, shop, booking, redeem, payment } = await seatPaidWithCredit();
    const firstCredit = (await payment())?.providerRef;
    await releaseTripCreditForBooking(db, shop.id, booking.id, true);
    expect((await redeemTripCredit(db, { ...redeem, attemptId: randomUUID() })).ok).toBe(true);
    const secondCredit = (await payment())?.providerRef;
    expect(secondCredit).not.toBe(firstCredit);

    await db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.shopId, shop.id), eq(bookings.id, booking.id)));
    await releaseTripCreditForBooking(db, shop.id, booking.id);
    expect(await payment()).toMatchObject({
      provider: "trip_credit_returned",
      providerRef: secondCredit,
    });
  });

  it("leaves no returned-credit note when the seat was never canceled", async () => {
    const { db, shop, booking, payment, balance } = await seatPaidWithCredit();
    expect(await releaseTripCreditForBooking(db, shop.id, booking.id, true)).toEqual({
      returnedCents: 10_000,
      currentCreditReturned: false,
    });
    expect(await balance()).toBe(10_000);
    expect(await payment()).toMatchObject({ status: "unpaid", provider: null });
  });
});
