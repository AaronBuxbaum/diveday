import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { countDivesSpentOnBooking } from "@/db/money/dive-packages";
import { getBookingPayment, listBookingPaymentEvents, setSeatSource } from "@/db/money/payments";
import { returnedOnSeats } from "@/db/money/seat-sources";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookings, divePackageEntitlements, tripsWithDeleted } from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  FARE_CENTS,
  GEAR_CENTS,
  type MoneyWorld,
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

type Ana = Awaited<ReturnType<typeof anaHoldsAPackage>>;
type Seat = Ana["seat"];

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
  const IN_STRIPE = (world: MoneyWorld) => world.refundGear(ctx.db);
  const IN_DIVEDAY = (world: MoneyWorld) => world.refundGearInDiveDay(ctx.db);

  async function gearPaidUnderThePackage() {
    const ana = await anaHoldsAPackage();
    await ana.world.payForGear(ctx.db);
    await settle(ana.seat);
    return ana;
  }

  async function gearRefundedUnderThePackage(refund = IN_STRIPE) {
    const ana = await gearPaidUnderThePackage();
    await refund(ana.world);
    return ana;
  }

  it.each([
    ["in Stripe", IN_STRIPE],
    ["in DiveDay", IN_DIVEDAY],
    [
      "in Stripe, one part after another",
      async (world: MoneyWorld) => {
        await world.refundGear(ctx.db, 1_000);
        await world.refundGear(ctx.db, GEAR_CENTS);
      },
    ],
  ])("stays paid by its dives when the gear is refunded %s", async (_where, refund) => {
    const { world, seat, payment, divesSpent } = await gearRefundedUnderThePackage(refund);
    expect(await payment()).toMatchObject({
      status: "paid",
      amountCents: 0,
      provider: "dive_package",
    });
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
    expect(await paymentBlockers(world)).toEqual([]);
    const [newest] = await listBookingPaymentEvents(ctx.db, seat.shopId, seat.bookingId);
    expect(newest).toMatchObject({
      operation: expect.stringContaining("refund"),
      sourceHeldCents: 0,
    });
    expect(await returnedOnSeats(ctx.db, seat.shopId, [seat.bookingId])).toEqual(
      new Map([[seat.bookingId, GEAR_CENTS]]),
    );
  });

  it("names the invoice that still holds part of the gear money", async () => {
    const { world, payment } = await gearPaidUnderThePackage();
    await world.refundGear(ctx.db, 1_000);
    expect(await payment()).toMatchObject({
      status: "partly_refunded",
      amountCents: GEAR_CENTS - 1_000,
      provider: "stripe",
    });
    expect(await paymentBlockers(world)).toEqual([]);
  });

  it("holds the gear money again when its refund fails, and still boards", async () => {
    const { world, seat, payment } = await gearRefundedUnderThePackage();
    await world.gearRefundFailed(ctx.db);
    expect(await payment()).toMatchObject({ status: "paid", ...GEAR_MONEY });
    expect(await paymentBlockers(world)).toEqual([]);
    await release(seat);
    expect(await payment()).toMatchObject({ status: "deposit_paid", ...GEAR_MONEY });
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  });

  it("is unpaid once its dives go back after the gear refund", async () => {
    const { world, seat, payment } = await gearRefundedUnderThePackage();
    await release(seat);
    expect(await payment()).toMatchObject({ status: "unpaid", provider: null });
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  });

  it.each([
    [
      "after",
      async (ana: Ana) => {
        await IN_STRIPE(ana.world);
        await release(ana.seat);
      },
    ],
    [
      "before",
      async (ana: Ana) => {
        await release(ana.seat);
        await IN_STRIPE(ana.world);
      },
    ],
  ])(
    "holds only gear money when the refund fails and the dives went back %s it",
    async (_when, end) => {
      const ana = await gearPaidUnderThePackage();
      await end(ana);
      await ana.world.gearRefundFailed(ctx.db);
      expect(await ana.payment()).toMatchObject({ status: "deposit_paid", ...GEAR_MONEY });
      expect(await paymentBlockers(ana.world)).toEqual(["payment_due"]);
    },
  );

  it.each([
    ["no package", async () => {}],
    [
      "dives that went back",
      async ({ seat }: Ana) => {
        await settle(seat);
        await release(seat);
      },
    ],
    [
      "dives for part of the day",
      async ({ seat, world }: Ana) => {
        await settle(seat);
        await ctx.db
          .update(tripsWithDeleted)
          .set({ plannedDives: DIVES_ON_THE_DAY + 1 })
          .where(eq(tripsWithDeleted.id, world.tripId));
      },
    ],
  ])("reads refunded with %s", async (_why, dives) => {
    const ana = await anaHoldsAPackage();
    await ana.world.payForGear(ctx.db);
    await dives(ana);
    await IN_STRIPE(ana.world);
    expect(await ana.payment()).toMatchObject({ status: "refunded", amountCents: 0 });
    expect(await paymentBlockers(ana.world)).toEqual(["payment_refunded"]);
  });

  it("records the refund on a cancelled seat", async () => {
    const { world, seat, payment } = await gearPaidUnderThePackage();
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, seat.bookingId));
    await IN_STRIPE(world);
    expect(await payment()).toMatchObject({ status: "refunded", amountCents: 0 });
  });

  it("stays paid by its dives when an online deposit's refund fails, and lists it as owed", async () => {
    const { world, payment } = await gearPaidUnderThePackage();
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await IN_STRIPE(world);
    await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
    expect(await payment()).toMatchObject({ status: "paid", provider: "dive_package" });
    await world.refundFailed(ctx.db, "deposit", { id: "re_deposit", cents: DEPOSIT_CENTS });
    expect(await payment()).toMatchObject({ status: "paid", provider: "dive_package" });
    expect(await listUnfinished(ctx.db, world.shopId, "failed_refund")).toMatchObject([
      { amountCents: DEPOSIT_CENTS },
    ]);
  });

  it("spends them again when the call-off gave them back after the refund", async () => {
    const { seat, payment, divesSpent } = await gearRefundedUnderThePackage();
    const calledOffAt = nowDate();
    await release(seat);
    await settleConfirmed(seat, calledOffAt);
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
    expect(await payment()).toMatchObject({ status: "paid", provider: "dive_package" });
  });

  it("spends them again when staff confirm a diver whose dives went back after the refund", async () => {
    const { world, seat, payment, divesSpent } = await gearRefundedUnderThePackage();
    await release(seat);
    expect(await divesSpent()).toBe(0);
    await settleConfirmed(seat);
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
    expect(await payment()).toMatchObject({ status: "paid", provider: "dive_package" });
    expect(await paymentBlockers(world)).toEqual([]);
  });

  it("spends none when nothing was called off", async () => {
    const { seat, divesSpent } = await releasedThenRefunded();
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
