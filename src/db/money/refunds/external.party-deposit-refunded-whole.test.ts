import "@/test/harness";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { checkoutsOfEitherPurpose } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  type MoneyWorld,
  openMoneyWorld,
  REST_CENTS,
  type SeatName,
} from "@/test/seat-money-world";

const ctx = fileScopedShopContext();
const PARTY_DEPOSIT = 2 * DEPOSIT_CENTS;

async function partyThatMustPay() {
  const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
  await upsertTripRequirements(ctx.db, {
    shopId: world.shopId,
    tripId: world.tripId,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
  });
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  return world;
}

async function seatNow(world: MoneyWorld, name: SeatName = "ana") {
  const { seats, parkedRefundCents } = await world.books(ctx.db);
  const readiness = await getBookingReadiness(ctx.db, world.shopId, world.seatIds[name]);
  return {
    status: seats[name]?.status,
    heldCents: seats[name]?.heldCents,
    blockers: readiness?.blockers.map(({ code }) => code),
    parkedRefundCents,
  };
}

const NOTHING_HELD = {
  status: "refunded",
  heldCents: 0,
  blockers: ["payment_refunded"],
  parkedRefundCents: 0,
};

it("blocks every seat the shared deposit paid for as soon as Stripe gave it all back", async () => {
  const world = await partyThatMustPay();
  expect((await seatNow(world)).blockers).toEqual([]);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  expect(await seatNow(world, "ana")).toEqual(NOTHING_HELD);
  expect(await seatNow(world, "ben")).toEqual(NOTHING_HELD);
  expect(await world.matchRefund(ctx.db, "ana")).toBe("nothing_parked");
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  expect(await seatNow(world, "ana")).toEqual(NOTHING_HELD);
});

it("blocks them too when Stripe never named the total it settled", async () => {
  const world = await partyThatMustPay();
  await ctx.db
    .update(checkoutsOfEitherPurpose)
    .set({ settledTotalCents: null })
    .where(eq(checkoutsOfEitherPurpose.id, world.chargeIds.deposit));
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  expect(await seatNow(world, "ana")).toEqual(NOTHING_HELD);
  expect(await seatNow(world, "ben")).toEqual(NOTHING_HELD);
});

it("blocks them when the last part goes back, whatever staff had matched before it", async () => {
  const world = await partyThatMustPay();
  await world.chargeRefunded(ctx.db, "deposit", 2_000);
  await world.chargeRefunded(ctx.db, "deposit", 4_000);
  expect((await seatNow(world)).blockers).toEqual([]);
  expect(await world.matchRefund(ctx.db, "ben")).toBe("attributed");
  expect(await world.matchRefund(ctx.db, "ben")).toBe("attributed");
  expect(await seatNow(world, "ben")).toEqual({ ...NOTHING_HELD, parkedRefundCents: 1_000 });
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  expect(await seatNow(world, "ana")).toEqual(NOTHING_HELD);
  expect(await seatNow(world, "ben")).toEqual(NOTHING_HELD);
});

it("leaves each seat what its own balance or cash paid", async () => {
  const world = await partyThatMustPay();
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.takeCash(ctx.db, "ben", "deposit_paid", 2_000);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  expect(await seatNow(world, "ana")).toEqual({
    status: "partly_refunded",
    heldCents: REST_CENTS,
    blockers: [],
    parkedRefundCents: 0,
  });
  expect(await seatNow(world, "ben")).toEqual({
    status: "partly_refunded",
    heldCents: 2_000,
    blockers: [],
    parkedRefundCents: 0,
  });
  await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
  expect(await seatNow(world, "ana")).toEqual(NOTHING_HELD);
});

it.each(["balance", "invoice"] as const)(
  "does not clear a party seat to board once Stripe gave back the deposit, then the %s",
  async (rest) => {
    const world = await partyThatMustPay();
    await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
    await world.payOnline(ctx.db, rest, REST_CENTS);
    await world.chargeRefunded(ctx.db, rest, REST_CENTS);
    expect(await seatNow(world)).toEqual(NOTHING_HELD);
  },
);

it("does not clear it either when the balance was paid before the deposit went back", async () => {
  const world = await partyThatMustPay();
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
  expect(await seatNow(world)).toEqual(NOTHING_HELD);
});

it("takes the seat's deposit out of every refund parked against it", async () => {
  const world = await partyThatMustPay();
  await world.chargeRefunded(ctx.db, "deposit", 2_000);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
  expect(await seatNow(world)).toEqual(NOTHING_HELD);
  expect(await seatNow(world, "ben")).toEqual(NOTHING_HELD);
});

it("still guesses at no seat while part of the deposit is left at Stripe", async () => {
  const world = await partyThatMustPay();
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
  expect(await seatNow(world)).toEqual({
    status: "partly_refunded",
    heldCents: DEPOSIT_CENTS,
    blockers: [],
    parkedRefundCents: DEPOSIT_CENTS,
  });
});

it("keeps what the shop still holds when only part of the balance goes back", async () => {
  const world = await partyThatMustPay();
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "balance", 2_000);
  expect(await seatNow(world)).toEqual({
    status: "partly_refunded",
    heldCents: REST_CENTS - 2_000,
    blockers: [],
    parkedRefundCents: 0,
  });
});
