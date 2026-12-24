import "@/test/harness";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { fileScopedShopContext } from "@/test/db";
import { openMoneyWorld } from "@/test/seat-money-world";

const ctx = fileScopedShopContext();
const SHARE = 3_000;
const WHOLE = 2 * SHARE;
const ANA_KEEPS_HERS = { status: "deposit_paid", heldCents: SHARE };

const open = () => openMoneyWorld(ctx, { seats: ["ana", "ben"] });
type World = Awaited<ReturnType<typeof open>>;

async function bensRefundFails(world: World, cents = SHARE) {
  await world.payOnline(ctx.db, "deposit", WHOLE);
  await world.chargeRefunded(ctx.db, "deposit", cents);
  expect(await world.matchRefund(ctx.db, "ben")).toBe("attributed");
  await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents });
}

async function anaMayBoard(world: World) {
  await upsertTripRequirements(ctx.db, {
    shopId: world.shopId,
    tripId: world.tripId,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
  });
  const readiness = await getBookingReadiness(ctx.db, world.shopId, world.seatIds.ana);
  return !readiness?.blockers.some(({ code }) => code.startsWith("payment"));
}

describe("one diver's refund from a shared deposit, made again after it failed", () => {
  it("never comes off the other diver, who still boards", async () => {
    const world = await open();
    await bensRefundFails(world);
    await world.chargeRefunded(ctx.db, "deposit", SHARE);
    const books = await world.books(ctx.db);
    expect(books).toMatchObject({
      seats: { ana: ANA_KEEPS_HERS, ben: { status: "refunded", heldCents: 0 } },
      returnedWithNoSeatCents: 0,
      parkedRefundCents: 0,
      ledger: { deposit: SHARE },
    });
    expect(await anaMayBoard(world)).toBe(true);
  });

  it("changes nothing when Stripe repeats either message", async () => {
    const world = await open();
    await bensRefundFails(world);
    await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents: SHARE });
    await world.chargeRefunded(ctx.db, "deposit", SHARE);
    const settled = await world.books(ctx.db);
    await world.chargeRefunded(ctx.db, "deposit", SHARE);
    await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents: SHARE });
    expect(await world.books(ctx.db)).toEqual(settled);
  });

  it("waits for staff when the amount is not the one that failed", async () => {
    const world = await open();
    await bensRefundFails(world);
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: ANA_KEEPS_HERS },
      parkedRefundCents: 1_000,
      returnedWithNoSeatCents: SHARE,
    });
    expect(await anaMayBoard(world)).toBe(true);
  });

  it("still takes the rest of the deposit off both divers", async () => {
    const world = await open();
    await bensRefundFails(world);
    await world.chargeRefunded(ctx.db, "deposit", WHOLE);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: {
        ana: { status: "refunded", heldCents: 0 },
        ben: { status: "refunded", heldCents: 0 },
      },
      returnedWithNoSeatCents: 0,
      parkedRefundCents: 0,
    });
  });

  it("uses up only what it gives back when two failed refunds came back", async () => {
    const world = await open();
    await world.payOnline(ctx.db, "deposit", WHOLE);
    await world.chargeRefunded(ctx.db, "deposit", 2_000);
    await world.chargeRefunded(ctx.db, "deposit", WHOLE);
    await world.refundFailed(ctx.db, "deposit", { id: "re_first", cents: 2_000 });
    await world.refundFailed(ctx.db, "deposit", { id: "re_rest", cents: WHOLE - 2_000 });
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: { heldCents: 0 }, ben: { heldCents: 0 } },
      returnedWithNoSeatCents: WHOLE - 1_000,
      parkedRefundCents: 0,
      ledger: { deposit: WHOLE - 1_000 },
    });
  });

  it("counts nothing against a diver who cancelled before the deposit was paid", async () => {
    const world = await open();
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.payOnline(ctx.db, "deposit", WHOLE);
    await world.chargeRefunded(ctx.db, "deposit", WHOLE);
    await world.refundFailed(ctx.db, "deposit", { id: "re_whole", cents: WHOLE });
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: { heldCents: 0 }, ben: { status: "refunded", heldCents: 0 } },
      returnedWithNoSeatCents: WHOLE - 1_000,
      parkedRefundCents: 0,
    });
  });
});
