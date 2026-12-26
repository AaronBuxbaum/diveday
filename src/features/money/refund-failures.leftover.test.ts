import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import {
  releasePackageCoverageForBooking,
  settleConfirmedPackageCoverage,
} from "@/db/bookings/bookings";
import { getBookingPayment } from "@/db/money/payments";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookings } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  GEAR_CENTS,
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

async function depositPaid() {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
  return world;
}

async function depositSentBackInTwoParts(world: MoneyWorld) {
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS - SMALL_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  expect(await payment(world)).toMatchObject({ status: "refunded" });
}

const smallRefundFails = (world: MoneyWorld) =>
  world.refundFailed(ctx.db, "deposit", { id: "re_small", cents: SMALL_CENTS });

describe("a small refund that fails after everything on the seat went back", () => {
  it("holds the diver for payment and lists the money as owed", async () => {
    const world = await depositPaid();
    await depositSentBackInTwoParts(world);
    await smallRefundFails(world);
    expect(await payment(world)).toMatchObject({ amountCents: SMALL_CENTS });
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
    expect(await listUnfinished(ctx.db, world.shopId, "failed_refund")).toMatchObject([
      { amountCents: SMALL_CENTS },
    ]);
  });

  it.each(["restore", "rebook"] as const)(
    "holds a canceled diver after a %s",
    async (comesBack) => {
      const world = await depositPaid();
      await world.cancel(ctx.db, "ana", () => "refused");
      await depositSentBackInTwoParts(world);
      await smallRefundFails(world);
      await world[comesBack](ctx.db, "ana");
      expect(await paymentBlockers(world)).toEqual(["payment_due"]);
    },
  );

  it("still holds them when part of what bounced is sent back again", async () => {
    const world = await depositPaid();
    await depositSentBackInTwoParts(world);
    await smallRefundFails(world);
    await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS - 100);
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  });

  it("clears them once every refund has failed", async () => {
    const world = await depositPaid();
    await depositSentBackInTwoParts(world);
    await smallRefundFails(world);
    await world.refundFailed(ctx.db, "deposit", {
      id: "re_rest",
      cents: DEPOSIT_CENTS - SMALL_CENTS,
    });
    expect(await payment(world)).toMatchObject({
      status: "deposit_paid",
      amountCents: DEPOSIT_CENTS,
    });
    expect(await paymentBlockers(world)).toEqual([]);
  });

  it("clears them once they pay again", async () => {
    const world = await depositPaid();
    await depositSentBackInTwoParts(world);
    await smallRefundFails(world);
    expect(await world.takeCash(ctx.db, "ana", "paid", REST_CENTS)).toBe(true);
    expect(await paymentBlockers(world)).toEqual([]);
  });

  it("still boards a diver given back only part of their money", async () => {
    const world = await depositPaid();
    await world.chargeRefunded(ctx.db, "deposit", SMALL_CENTS);
    expect(await payment(world)).toMatchObject({ status: "partly_refunded" });
    expect(await paymentBlockers(world)).toEqual([]);
  });
});

describe("a gear refund that fails once the package dives went back", () => {
  async function gearRefundFails({
    online,
    divesGoBack = true,
  }: {
    online: readonly ("deposit" | "balance")[];
    divesGoBack?: boolean;
  }) {
    const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
    const { shopId } = world;
    const bookingId = world.seatIds.ana;
    const { personId } = firstRow(
      await ctx.db.select().from(bookings).where(eq(bookings.id, bookingId)),
      "Ana's seat",
    );
    await world.payForGear(ctx.db);
    advanceClock();
    await settleConfirmedPackageCoverage(ctx.db, { shopId, bookingId, personId });
    for (const charge of online)
      await world.payOnline(ctx.db, charge, charge === "deposit" ? DEPOSIT_CENTS : REST_CENTS);
    await world.refundGear(ctx.db);
    advanceClock();
    if (divesGoBack) await releasePackageCoverageForBooking(ctx.db, shopId, bookingId);
    await world.gearRefundFailed(ctx.db);
    return world;
  }

  it("asks for the balance when only a deposit is left", async () => {
    const world = await gearRefundFails({ online: ["deposit"] });
    expect(await payment(world)).toMatchObject({
      status: "deposit_paid",
      amountCents: DEPOSIT_CENTS + GEAR_CENTS,
    });
    expect(await paymentBlockers(world)).toEqual([]);
  });

  it("stays paid when the whole fare was paid online", async () => {
    const world = await gearRefundFails({ online: ["deposit", "balance"] });
    expect(await payment(world)).toMatchObject({ status: "paid" });
  });

  it("stays paid while the dives are still spent", async () => {
    const world = await gearRefundFails({ online: ["deposit"], divesGoBack: false });
    expect(await payment(world)).toMatchObject({ status: "paid" });
  });
});
