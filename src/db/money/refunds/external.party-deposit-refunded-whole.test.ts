import { expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  type MoneyWorld,
  openMoneyWorld,
  REST_CENTS,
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

async function anaNow(world: MoneyWorld) {
  const { seats, parkedRefundCents } = await world.books(ctx.db);
  const readiness = await getBookingReadiness(ctx.db, world.shopId, world.seatIds.ana);
  return {
    status: seats.ana?.status,
    heldCents: seats.ana?.heldCents,
    blockers: readiness?.blockers.map(({ code }) => code),
    parkedRefundCents,
  };
}

const NOTHING_HELD = {
  status: "refunded",
  heldCents: 0,
  blockers: ["payment_refunded"],
  parkedRefundCents: DEPOSIT_CENTS,
};

it.each(["balance", "invoice"] as const)(
  "does not clear a party seat to board once Stripe gave back the deposit, then the %s",
  async (rest) => {
    const world = await partyThatMustPay();
    await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
    await world.payOnline(ctx.db, rest, REST_CENTS);
    await world.chargeRefunded(ctx.db, rest, REST_CENTS);
    expect(await anaNow(world)).toEqual(NOTHING_HELD);
  },
);

it("does not clear it either when the balance was paid before the deposit went back", async () => {
  const world = await partyThatMustPay();
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
  expect(await anaNow(world)).toEqual(NOTHING_HELD);
});

it("takes the seat's deposit out of every refund parked against it", async () => {
  const world = await partyThatMustPay();
  await world.chargeRefunded(ctx.db, "deposit", 2_000);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
  expect(await anaNow(world)).toEqual(NOTHING_HELD);
  expect(await world.matchRefund(ctx.db, "ben")).toBe("attributed");
  const { seats, parkedRefundCents } = await world.books(ctx.db);
  expect({ ben: seats.ben?.status, parkedRefundCents }).toEqual({
    ben: "refunded",
    parkedRefundCents: 0,
  });
});

it("still guesses at no seat while part of the deposit is left at Stripe", async () => {
  const world = await partyThatMustPay();
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
  expect(await anaNow(world)).toEqual({
    status: "partly_refunded",
    heldCents: DEPOSIT_CENTS,
    blockers: [],
    parkedRefundCents: DEPOSIT_CENTS,
  });
});

it("keeps what the shop still holds when only part of the balance goes back", async () => {
  const world = await partyThatMustPay();
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.payOnline(ctx.db, "balance", REST_CENTS);
  await world.chargeRefunded(ctx.db, "balance", 2_000);
  expect(await anaNow(world)).toEqual({
    status: "partly_refunded",
    heldCents: REST_CENTS - 2_000,
    blockers: [],
    parkedRefundCents: DEPOSIT_CENTS,
  });
});
