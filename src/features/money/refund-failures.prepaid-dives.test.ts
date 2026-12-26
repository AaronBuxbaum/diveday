import "@/test/harness";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { releasePackageCoverageForBooking } from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, type MoneyWorld, openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();
const SMALL_CENTS = 500;

async function paymentBlockers({ shopId, tripId, seatIds }: MoneyWorld) {
  await upsertTripRequirements(ctx.db, {
    shopId,
    tripId,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
  });
  const readiness = await getBookingReadiness(ctx.db, shopId, seatIds.ana);
  return readiness?.blockers.map(({ code }) => code).filter((code) => code.startsWith("payment"));
}

const payment = ({ shopId, seatIds }: MoneyWorld) => getBookingPayment(ctx.db, shopId, seatIds.ana);

async function sendBackAndBounceFive(world: MoneyWorld) {
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS - SMALL_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.refundFailed(ctx.db, "deposit", { id: "re_small", cents: SMALL_CENTS });
  expect(await payment(world)).toMatchObject({ amountCents: SMALL_CENTS });
}

describe("a seat left holding only $5 of bounced refund", () => {
  it("does not ask a diver for money when their prepaid dives cover the restored seat", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await world.cancel(ctx.db, "ana", () => "refused");
    await sendBackAndBounceFive(world);
    await world.restore(ctx.db, "ana");
    expect(await paymentBlockers(world)).toEqual([]);
  });

  it("asks for payment once those dives go back to the diver", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await world.cancel(ctx.db, "ana", () => "refused");
    await sendBackAndBounceFive(world);
    await world.restore(ctx.db, "ana");
    advanceClock();
    await releasePackageCoverageForBooking(ctx.db, world.shopId, world.seatIds.ana);
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  });
});
