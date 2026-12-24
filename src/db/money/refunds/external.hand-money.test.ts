import "@/test/harness";
import { expect, it } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();

async function seatAfterAPartialStripeRefund(cashCents: number) {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
  if (cashCents > 0) await world.takeCash(ctx.db, "ana", "deposit_paid", cashCents);
  await world.chargeRefunded(ctx.db, "deposit", 1_000);
  return getBookingPayment(ctx.db, world.shopId, world.seatIds.ana);
}

it("keeps the cash and its method on a seat when Stripe gives part of the deposit back", async () => {
  expect(await seatAfterAPartialStripeRefund(2_000)).toMatchObject({
    status: "partly_refunded",
    amountCents: DEPOSIT_CENTS - 1_000 + 2_000,
    manualHeldCents: 2_000,
    method: "cash",
  });
});

it("names no method on a seat that holds only Stripe money", async () => {
  expect(await seatAfterAPartialStripeRefund(0)).toMatchObject({
    status: "partly_refunded",
    amountCents: DEPOSIT_CENTS - 1_000,
    manualHeldCents: 0,
    method: null,
  });
});
