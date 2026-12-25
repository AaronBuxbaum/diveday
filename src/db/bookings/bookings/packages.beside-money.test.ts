import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { countDivesSpentOnBooking } from "@/db/money/dive-packages";
import { getBookingPayment, setSeatSource } from "@/db/money/payments";
import { bookings, divePackageEntitlements } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  FARE_CENTS,
  GEAR_CENTS,
  openMoneyWorld,
  REST_CENTS,
} from "@/test/seat-money-world";
import {
  releasePackageCoverageForBooking,
  settleConfirmedPackageCoverage,
  settlePackageCoverage,
} from "./packages";

const ctx = fileScopedShopContext();
const DIVES_ON_THE_DAY = 2;
const GEAR_MONEY = { amountCents: GEAR_CENTS, provider: "stripe" };

async function anaHoldsAPackage() {
  const world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
  const { shopId, seatIds } = world;
  const bookingId = seatIds.ana;
  const seat = firstRow(
    await ctx.db.select().from(bookings).where(eq(bookings.id, bookingId)),
    "Ana's seat",
  );
  return {
    world,
    seat: { shopId, bookingId, personId: seat.personId },
    payment: () => getBookingPayment(ctx.db, shopId, bookingId),
    divesSpent: () => countDivesSpentOnBooking(ctx.db, shopId, bookingId),
  };
}

type Seat = Awaited<ReturnType<typeof anaHoldsAPackage>>["seat"];

const settle = (seat: Seat) => {
  advanceClock();
  return settlePackageCoverage(ctx.db, {
    ...seat,
    identityUnconfirmed: false,
    trip: { courseId: null, plannedDives: DIVES_ON_THE_DAY, isRehearsal: false },
    participantType: "diver",
  });
};
const release = ({ shopId, bookingId }: Seat) => {
  advanceClock();
  return releasePackageCoverageForBooking(ctx.db, shopId, bookingId);
};
const settleConfirmed = (seat: Seat, calledOffAt?: Date) => {
  advanceClock();
  return settleConfirmedPackageCoverage(ctx.db, { ...seat, calledOffAt });
};

describe("package dives on a seat that already has a payment", () => {
  it("keeps the gear money beside the dives, and once they go back", async () => {
    const { world, seat, payment, divesSpent } = await anaHoldsAPackage();
    await world.payForGear(ctx.db);
    await settle(seat);
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
    expect(await payment()).toMatchObject({ status: "paid", ...GEAR_MONEY });
    await release(seat);
    expect(await divesSpent()).toBe(0);
    expect(await payment()).toMatchObject({ status: "deposit_paid", ...GEAR_MONEY });
  });

  it("spends no dive on a waived seat", async () => {
    const { world, seat, payment } = await anaHoldsAPackage();
    await world.markWithNoMoney(ctx.db, "ana", "waived");
    expect(await settle(seat)).toEqual([]);
    expect(await payment()).toMatchObject({ status: "waived" });
  });

  it("spends no dive where cash paid the fare", async () => {
    const { world, seat, payment } = await anaHoldsAPackage();
    await world.takeCash(ctx.db, "ana", "paid", FARE_CENTS);
    expect(await settle(seat)).toEqual([]);
    expect(await payment()).toMatchObject({ status: "paid", amountCents: FARE_CENTS });
  });

  it("leaves an online fare paid when the dives under it go back", async () => {
    const { world, seat, payment } = await anaHoldsAPackage();
    await world.payForGear(ctx.db);
    await settle(seat);
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await world.payOnline(ctx.db, "balance", REST_CENTS);
    expect(await release(seat)).toHaveLength(DIVES_ON_THE_DAY);
    expect(await payment()).toMatchObject({
      status: "paid",
      amountCents: GEAR_CENTS + FARE_CENTS,
    });
  });

  it("names the package again on a seat whose dives came back first", async () => {
    const { seat, payment } = await anaHoldsAPackage();
    await settle(seat);
    await release(seat);
    expect(await payment()).toMatchObject({ status: "unpaid", provider: null });
    await settle(seat);
    expect(await payment()).toMatchObject({
      status: "paid",
      amountCents: 0,
      provider: "dive_package",
    });
  });

  it("spends a diver's last dive and leaves the rest of the day unpaid", async () => {
    const { seat, payment, divesSpent } = await anaHoldsAPackage();
    const [last, ...used] = await ctx.db
      .select()
      .from(divePackageEntitlements)
      .where(eq(divePackageEntitlements.personId, seat.personId));
    expect(last).toBeDefined();
    for (const { id } of used)
      await ctx.db.delete(divePackageEntitlements).where(eq(divePackageEntitlements.id, id));
    expect(await settle(seat)).toHaveLength(1);
    expect(await divesSpent()).toBe(1);
    expect(await payment()).toBeNull();
  });
});

describe("package dives and a refunded seat", () => {
  async function gearRefundedUnderThePackage() {
    const ana = await anaHoldsAPackage();
    await ana.world.payForGear(ctx.db);
    await settle(ana.seat);
    await ana.world.refundGear(ctx.db);
    expect(await ana.payment()).toMatchObject({ status: "refunded" });
    return ana;
  }

  it("spends them again when the call-off gave them back after the refund", async () => {
    const { seat, payment, divesSpent } = await gearRefundedUnderThePackage();
    const calledOffAt = nowDate();
    await release(seat);
    await settleConfirmed(seat, calledOffAt);
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
    expect(await payment()).toMatchObject({ status: "paid", provider: "dive_package" });
  });

  it("spends none when nothing was called off", async () => {
    const { seat, divesSpent } = await gearRefundedUnderThePackage();
    await release(seat);
    await settleConfirmed(seat);
    expect(await divesSpent()).toBe(0);
  });

  async function releasedThenRefunded() {
    const ana = await anaHoldsAPackage();
    await ana.world.payForGear(ctx.db);
    await settle(ana.seat);
    await release(ana.seat);
    const releasedAt = nowDate();
    await ana.world.refundGear(ctx.db);
    return { ...ana, releasedAt };
  }

  it("spends them again when they went back in the moment of the call-off", async () => {
    const { seat, releasedAt, divesSpent } = await releasedThenRefunded();
    await settleConfirmed(seat, releasedAt);
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
  });

  it("spends none when they went back before the call-off", async () => {
    const { seat, divesSpent } = await releasedThenRefunded();
    await settleConfirmed(seat, nowDate());
    expect(await divesSpent()).toBe(0);
  });

  it("spends none for a seat no package ever paid for", async () => {
    const { world, seat, divesSpent } = await anaHoldsAPackage();
    await world.payForGear(ctx.db);
    await world.refundGear(ctx.db);
    await settleConfirmed(seat, nowDate());
    expect(await divesSpent()).toBe(0);
  });

  it("spends them where the gear invoice still holds its money", async () => {
    const { world, seat, divesSpent } = await anaHoldsAPackage();
    await world.payForGear(ctx.db);
    const { shopId, bookingId } = seat;
    await setSeatSource(ctx.db, {
      shopId,
      bookingId,
      source: { from: "decision" },
      status: "refunded",
      currency: "usd",
      provider: "stripe",
      providerRef: "re_desk",
    });
    await settleConfirmed(seat);
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
  });
});

it("asks once and stops for a diver with no package", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  const seat = firstRow(
    await ctx.db.select().from(bookings).where(eq(bookings.id, world.seatIds.ana)),
    "Ana's seat",
  );
  const reads = vi.spyOn(ctx.db, "select");
  expect(
    await settle({ shopId: world.shopId, bookingId: seat.id, personId: seat.personId }),
  ).toEqual([]);
  expect(reads).toHaveBeenCalledTimes(1);
  reads.mockRestore();
});
