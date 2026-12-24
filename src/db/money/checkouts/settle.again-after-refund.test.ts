import { expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { DEPOSIT_CENTS, FARE_CENTS, openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();

async function seatWithDepositAndCash() {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.takeCash(ctx.db, "ana", "deposit_paid", 2_000);
  return world;
}

it("does not put a refunded deposit back on a seat when the settlement is read again", async () => {
  const world = await seatWithDepositAndCash();
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.takeCash(ctx.db, "ana", "paid", FARE_CENTS - 2_000);
  const before = await world.books(ctx.db);
  expect(before.seats.ana).toMatchObject({ status: "paid", heldCents: FARE_CENTS });

  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);

  expect(await world.books(ctx.db)).toEqual(before);
  expect((await world.sources(ctx.db)).ana).toMatchObject({ deposit: 0, hand: FARE_CENTS });
});

it("does not mark a seat paid again from a deposit that all went back", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.takeCash(ctx.db, "ana", "deposit_paid", 2_000);
  await world.markWithNoMoney(ctx.db, "ana", "unpaid");
  const before = await world.books(ctx.db);
  expect(before.seats.ana?.status).toBe("unpaid");

  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);

  expect(await world.books(ctx.db)).toEqual(before);
});
