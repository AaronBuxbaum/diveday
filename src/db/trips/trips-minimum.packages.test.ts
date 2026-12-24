import "@/test/harness";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { countDivesSpentOnBooking } from "@/db/money/dive-packages";
import { getBookingPayment, listBookingPaymentEvents } from "@/db/money/payments";
import { queueBookingRefundOnShopCancellation } from "@/db/money/refunds";
import { divePackageEntitlements } from "@/db/schema";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { openMoneyWorld } from "@/test/seat-money-world";
import { setTripStatus } from "./trips";
import { reinstateTrip } from "./trips-minimum";

const ctx = fileScopedShopContext();
const DIVES_ON_THE_DAY = 2;

let world: Awaited<ReturnType<typeof openMoneyWorld>>;

beforeEach(async () => {
  world = await openMoneyWorld(ctx, { seats: ["ana", "ben"], package: "covers the seat" });
  expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
});

const divesSpent = () => countDivesSpentOnBooking(ctx.db, world.shopId, world.seatIds.ana);
const anasPayment = () => getBookingPayment(ctx.db, world.shopId, world.seatIds.ana);

async function callOffByCrew() {
  advanceClock();
  await setTripStatus(ctx.db, {
    shopId: world.shopId,
    tripId: world.tripId,
    status: "cancelled",
  });
  return queueBookingRefundOnShopCancellation(ctx.db, {
    shopId: world.shopId,
    bookingId: world.seatIds.ana,
  });
}

async function reinstate() {
  advanceClock();
  expect(await reinstateTrip(ctx.db, world.shopId, world.tripId)).toMatchObject({ ok: true });
}

describe("a package seat on a departure called off and reinstated", () => {
  it("gives the dives back at once, even when staff may not refund", async () => {
    expect(await callOffByCrew()).toEqual({ status: "dive_returned" });
    expect(await divesSpent()).toBe(0);
    expect(await anasPayment()).toMatchObject({ status: "unpaid" });
    expect(await callOffByCrew()).toEqual({ status: "dive_returned" });
  });

  it("takes them again once when the departure is back, for a seat still held", async () => {
    await callOffByCrew();
    await reinstate();
    await reinstate();
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
    expect(await anasPayment()).toMatchObject({ status: "paid", provider: "dive_package" });
    const trail = await listBookingPaymentEvents(ctx.db, world.shopId, world.seatIds.ana);
    expect(trail[0]?.operation).toBe("package_consumed");
    expect(trail[1]?.operation).toBe("package_released");
    expect(await getBookingPayment(ctx.db, world.shopId, world.seatIds.ben)).toBeNull();
  });

  it("takes nothing for a seat the diver gave up meanwhile", async () => {
    await callOffByCrew();
    await cancelBooking(ctx.db, world.shopId, world.seatIds.ana);
    await reinstate();
    expect(await divesSpent()).toBe(0);
    expect(await anasPayment()).toMatchObject({ status: "unpaid" });
  });

  it("leaves the seat unpaid when the dives are gone", async () => {
    await callOffByCrew();
    await ctx.db
      .update(divePackageEntitlements)
      .set({ expiresAt: new Date("2020-01-01T00:00:00Z") })
      .where(eq(divePackageEntitlements.shopId, world.shopId));
    await reinstate();
    expect(await divesSpent()).toBe(0);
    expect(await anasPayment()).toMatchObject({ status: "unpaid" });
  });
});
