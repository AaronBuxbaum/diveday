import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { checkoutsOfEitherPurpose } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();
const WHOLE = 2 * DEPOSIT_CENTS;
const SMALLER = DEPOSIT_CENTS - 500;
const KEEPS_HERS = { status: "deposit_paid", heldCents: DEPOSIT_CENTS };
const GAVE_BACK = { status: "refunded", heldCents: 0 };

async function bensRefundFailed() {
  const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
  await world.payOnline(ctx.db, "deposit", WHOLE);
  await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
  expect(await world.matchRefund(ctx.db, "ben")).toBe("attributed");
  await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents: DEPOSIT_CENTS });
  expect((await world.books(ctx.db)).returnedWithNoSeatCents).toBe(DEPOSIT_CENTS);
  return world;
}

describe("a dashboard refund after an earlier one failed", () => {
  it("uses up the returned money when the amount is the same", async () => {
    const world = await bensRefundFailed();
    await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: KEEPS_HERS, ben: GAVE_BACK },
      parkedRefundCents: 0,
      returnedWithNoSeatCents: 0,
    });
  });

  it("waits for staff at another amount while one seat still holds money", async () => {
    const world = await bensRefundFailed();
    await world.chargeRefunded(ctx.db, "deposit", SMALLER);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: KEEPS_HERS },
      parkedRefundCents: SMALLER,
      returnedWithNoSeatCents: DEPOSIT_CENTS,
    });
  });

  it("uses up the returned money at another amount when no seat holds any", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
    await world.payOnline(ctx.db, "deposit", WHOLE);
    await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
    expect(await world.matchRefund(ctx.db, "ben")).toBe("attributed");
    await world.chargeRefunded(ctx.db, "deposit", WHOLE);
    await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents: DEPOSIT_CENTS });
    await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS + SMALLER);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: GAVE_BACK, ben: GAVE_BACK },
      parkedRefundCents: 0,
      returnedWithNoSeatCents: DEPOSIT_CENTS - SMALLER,
    });
  });

  it("waits for staff at another amount beside a canceled seat's payment", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
    await world.cancel(ctx.db, "ben", () => "refused");
    await world.payOnline(ctx.db, "deposit", WHOLE);
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents: 1_000 });
    await world.chargeRefunded(ctx.db, "deposit", 500);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: KEEPS_HERS },
      waitingForDesk: { deposit: DEPOSIT_CENTS - 1_000 },
      parkedRefundCents: 500,
      returnedWithNoSeatCents: 1_000,
    });
  });

  it("leaves nothing listed once the whole charge has gone back", async () => {
    const world = await bensRefundFailed();
    await world.chargeRefunded(ctx.db, "deposit", WHOLE);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: GAVE_BACK, ben: GAVE_BACK },
      parkedRefundCents: 0,
      returnedWithNoSeatCents: 0,
    });
  });
});

it("counts a discounted charge as gone once Stripe gave back what it took", async () => {
  const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
  await world.payOnline(ctx.db, "deposit", WHOLE);
  const discountOffCents = 1_000;
  await ctx.db
    .update(checkoutsOfEitherPurpose)
    .set({ settledTotalCents: null, discountOffCents })
    .where(eq(checkoutsOfEitherPurpose.id, world.chargeIds.deposit));
  await world.chargeRefunded(ctx.db, "deposit", WHOLE - discountOffCents);
  expect(await world.books(ctx.db)).toMatchObject({
    seats: { ana: { status: "refunded" }, ben: { status: "refunded" } },
    parkedRefundCents: 0,
  });
});
