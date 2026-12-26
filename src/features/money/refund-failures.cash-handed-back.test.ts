import "@/test/harness";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { getBookingPayment } from "@/db/money/payments";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  type MoneyWorld,
  openMoneyWorld,
  REST_CENTS,
} from "@/test/seat-money-world";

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

async function holdingOnlyFive() {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
  await sendBackAndBounceFive(world);
  return world;
}

describe("a seat left holding only $5 of bounced refund", () => {
  it("holds the diver after cash they paid since is handed back", async () => {
    const world = await holdingOnlyFive();
    expect(await world.takeCash(ctx.db, "ana", "paid", REST_CENTS)).toBe(true);
    expect(await world.handBack(ctx.db, "ana", REST_CENTS)).toBe(true);
    expect(await payment(world)).toMatchObject({ amountCents: SMALL_CENTS, handHeldCents: 0 });
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  });
});
