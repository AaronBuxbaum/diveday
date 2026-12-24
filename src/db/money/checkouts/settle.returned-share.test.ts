import "@/test/harness";
import { expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();
const PARTY_DEPOSIT = 2 * DEPOSIT_CENTS;

it("writes nothing for a seat whose whole share already went back", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
  await world.cancel(ctx.db, "ben", () => "refused");
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.chargeRefunded(ctx.db, "deposit", PARTY_DEPOSIT);
  await world.restore(ctx.db, "ben");
  const before = (await world.books(ctx.db)).seats.ben;
  await world.payOnline(ctx.db, "deposit", PARTY_DEPOSIT);
  const after = (await world.books(ctx.db)).seats.ben;
  expect(after).toEqual(before);
  expect(after?.status).not.toBe("deposit_paid");
});
