import "@/test/harness";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, openMoneyWorld } from "@/test/seat-money-world";
import { attributeUnattributedRefund, listUnattributedRefunds } from "./unattributed-refunds";

vi.mock("@/db/bookings/seat-locks", { spy: true });

const ctx = fileScopedShopContext();

it("locks every seat of the charge before it uses up the refund that failed", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
  await world.payOnline(ctx.db, "deposit", 2 * DEPOSIT_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  await world.matchRefund(ctx.db, "ben");
  await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents: DEPOSIT_CENTS });
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS - 500);
  expect(await listUnattributedRefunds(ctx.db, world.shopId)).toMatchObject([
    { cameBackCents: DEPOSIT_CENTS },
  ]);
  vi.mocked(lockSeatsInOrder).mockClear();
  expect(await world.matchToFailedRefund(ctx.db)).toBe("attributed");
  expect(lockSeatsInOrder).toHaveBeenCalledWith(
    expect.anything(),
    expect.arrayContaining([world.seatIds.ana, world.seatIds.ben]),
  );
});

it("answers not found for a seat or a held payment no id names", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
  await world.payOnline(ctx.db, "deposit", 2 * DEPOSIT_CENTS);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  const [parked] = await listUnattributedRefunds(ctx.db, world.shopId);
  const refund = {
    shopId: world.shopId,
    intentId: parked?.intentId ?? "",
    actorPersonId: randomUUID(),
  };
  for (const target of [{ bookingId: "no-such-seat" }, { holdId: "no-such-hold" }])
    expect(await attributeUnattributedRefund(ctx.db, { ...refund, target })).toEqual({
      status: "not_found",
    });
  expect((await world.books(ctx.db)).parkedRefundCents).toBe(DEPOSIT_CENTS);
});
