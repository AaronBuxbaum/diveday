import "@/test/harness";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { checkoutBookingsOfEitherPurpose } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  DEPOSIT_CENTS,
  FARE_CENTS,
  type MoneyWorld,
  openMoneyWorld,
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
  return world;
}

async function partyWhoseWholeRefundBounced() {
  const world = await partyThatMustPay();
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.refundFailed(ctx.db, "deposit", { id: "re_bounced", cents: PARTY_DEPOSIT });
  return world;
}

async function blockersOn(world: MoneyWorld, name: SeatName) {
  const readiness = await getBookingReadiness(ctx.db, world.shopId, world.seatIds[name]);
  return readiness?.blockers.map(({ code }) => code);
}

async function returnedToSeats(world: MoneyWorld) {
  const rows = await ctx.db
    .select({ cents: checkoutBookingsOfEitherPurpose.refundedToSeatCents })
    .from(checkoutBookingsOfEitherPurpose)
    .where(eq(checkoutBookingsOfEitherPurpose.shopId, world.shopId));
  return rows.map(({ cents }) => cents).filter((cents) => cents > 0);
}

it("takes a party seat's cash at the desk after the whole refund bounced", async () => {
  const world = await partyWhoseWholeRefundBounced();
  expect(await world.takeCash(ctx.db, "ana", "paid", FARE_CENTS)).toBe(true);
  expect(await blockersOn(world, "ana")).toEqual([]);
  expect(await blockersOn(world, "ben")).toEqual(["payment_refunded"]);
  const books = await world.books(ctx.db);
  expect(books.seats.ana).toMatchObject({ status: "paid", heldCents: FARE_CENTS });
  expect(books.returnedWithNoSeatCents).toBe(PARTY_DEPOSIT);
});

it("waives the rest of a seat with cash on it, and still shows the returned money", async () => {
  const world = await partyThatMustPay();
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.takeCash(ctx.db, "ben", "deposit_paid", 2_000);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.refundFailed(ctx.db, "deposit", { id: "re_bounced", cents: PARTY_DEPOSIT });
  expect(await world.markWithNoMoney(ctx.db, "ben", "waived")).toBe(true);
  expect(await blockersOn(world, "ben")).toEqual([]);
  expect((await world.books(ctx.db)).returnedWithNoSeatCents).toBe(PARTY_DEPOSIT);
});

it("lets the desk hand that cash back again", async () => {
  const world = await partyWhoseWholeRefundBounced();
  await world.takeCash(ctx.db, "ana", "paid", FARE_CENTS);
  expect(await world.handBack(ctx.db, "ana", FARE_CENTS)).toBe(true);
  expect(await blockersOn(world, "ana")).toEqual(["payment_refunded"]);
});

it("still refuses cash while a partial refund of the deposit waits to be matched", async () => {
  const world = await partyThatMustPay();
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "deposit", 1_000);
  await world.chargeRefunded(ctx.db, "deposit", 2_000);
  await world.refundFailed(ctx.db, "deposit", { id: "re_second", cents: 1_000 });
  const books = await world.books(ctx.db);
  expect(books.returnedWithNoSeatCents).toBe(1_000);
  expect(books.parkedRefundCents).toBeGreaterThan(0);
  expect(await world.takeCash(ctx.db, "ana", "paid", FARE_CENTS - DEPOSIT_CENTS)).toBe(false);
});

it("does not clear a restored seat when the refunded deposit's settlement is read again", async () => {
  const world = await partyThatMustPay();
  await world.cancel(ctx.db, "ben", () => "refused");
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  expect((await world.books(ctx.db)).waitingForDesk).toEqual({});
  await world.restore(ctx.db, "ben");
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  expect(await blockersOn(world, "ben")).toEqual(["payment_due"]);
  expect((await world.books(ctx.db)).seats.ben?.heldCents ?? 0).toBe(0);
});

it("blocks a restored seat that holds live money and an old hold when the whole deposit goes back", async () => {
  const world = await partyThatMustPay();
  await world.cancel(ctx.db, "ben", () => "refused");
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.restore(ctx.db, "ben");
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  expect(await blockersOn(world, "ana")).toEqual(["payment_refunded"]);
  expect(await blockersOn(world, "ben")).toEqual(["payment_refunded"]);
  expect(await returnedToSeats(world)).toEqual([DEPOSIT_CENTS, DEPOSIT_CENTS]);
});
