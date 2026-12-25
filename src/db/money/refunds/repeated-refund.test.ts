import "@/test/harness";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { checkoutBookingsOfEitherPurpose, paymentOperationIntents } from "@/db/schema";
import { listUnattributedRefunds } from "@/features/money/unattributed-refunds";
import { fileScopedShopContext } from "@/test/db";
import { FARE_CENTS, openMoneyWorld } from "@/test/seat-money-world";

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

  it("lets staff say it was the failed one, so no seat moves and Ben can pay", async () => {
    const world = await open();
    await bensRefundFails(world);
    await world.chargeRefunded(ctx.db, "deposit", 2_500);
    const [waiting] = await listUnattributedRefunds(ctx.db, world.shopId);
    expect(waiting).toMatchObject({ amountCents: 2_500, cameBackCents: SHARE });
    expect(await world.takeCash(ctx.db, "ben", "paid", FARE_CENTS)).toBe(false);

    expect(await world.matchToFailedRefund(ctx.db)).toBe("attributed");
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: ANA_KEEPS_HERS, ben: { status: "refunded", heldCents: 0 } },
      parkedRefundCents: 0,
      returnedWithNoSeatCents: SHARE - 2_500,
    });
    const [matched] = await ctx.db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.id, waiting?.intentId ?? ""));
    expect(matched).toMatchObject({ status: "succeeded" });
    expect(matched?.markedHandledByPersonId).not.toBeNull();
    expect(await anaMayBoard(world)).toBe(true);
    expect(await world.takeCash(ctx.db, "ben", "paid", FARE_CENTS)).toBe(true);
  });

  it("matches a refund made again in two halves without touching Ana", async () => {
    const world = await open();
    await bensRefundFails(world);
    await world.chargeRefunded(ctx.db, "deposit", 1_500);
    await world.chargeRefunded(ctx.db, "deposit", SHARE);
    expect(await world.matchToFailedRefund(ctx.db)).toBe("attributed");
    expect(await world.matchToFailedRefund(ctx.db)).toBe("attributed");
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: ANA_KEEPS_HERS },
      parkedRefundCents: 0,
      returnedWithNoSeatCents: 0,
    });
  });

  it("offers no failed refund where none came back", async () => {
    const world = await open();
    await world.payOnline(ctx.db, "deposit", WHOLE);
    await world.chargeRefunded(ctx.db, "deposit", SHARE);
    expect(await listUnattributedRefunds(ctx.db, world.shopId)).toMatchObject([
      { cameBackCents: 0 },
    ]);
    expect(await world.matchToFailedRefund(ctx.db)).toBe("nothing_held");
    expect((await world.books(ctx.db)).parkedRefundCents).toBe(SHARE);
  });
});

describe("what a refund takes from the money that came back", () => {
  const countedToSeats = async (world: World) => {
    const seats = await ctx.db
      .select()
      .from(checkoutBookingsOfEitherPurpose)
      .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, world.chargeIds.deposit));
    const of = (bookingId: string) =>
      seats.find((seat) => seat.bookingId === bookingId)?.refundedToSeatCents;
    return { ana: of(world.seatIds.ana), ben: of(world.seatIds.ben) };
  };
  const waitingFailures = async (world: World) =>
    (
      await ctx.db
        .select()
        .from(paymentOperationIntents)
        .where(
          and(
            eq(paymentOperationIntents.checkoutId, world.chargeIds.deposit),
            eq(paymentOperationIntents.status, "started"),
          ),
        )
    ).map(({ stripeObjectId, amountCents }) => [stripeObjectId, amountCents]);

  async function bothRefundsFail(world: World, first: number, second: number) {
    await world.payOnline(ctx.db, "deposit", WHOLE);
    await world.chargeRefunded(ctx.db, "deposit", WHOLE);
    await world.refundFailed(ctx.db, "deposit", { id: "re_first", cents: first });
    await world.refundFailed(ctx.db, "deposit", { id: "re_second", cents: second });
  }

  it("takes the refund of the same amount, not the oldest", async () => {
    const world = await open();
    await bothRefundsFail(world, 2_000, SHARE);
    await world.chargeRefunded(ctx.db, "deposit", WHOLE - 2_000);
    expect(await waitingFailures(world)).toEqual([["re_first", 2_000]]);
  });

  it("counts it to one seat, not to each", async () => {
    const world = await open();
    await bothRefundsFail(world, SHARE, SHARE);
    expect(await countedToSeats(world)).toEqual({ ana: 0, ben: 0 });
    await world.chargeRefunded(ctx.db, "deposit", SHARE);
    const { ana = 0, ben = 0 } = await countedToSeats(world);
    expect([ana, ben].toSorted((a, b) => a - b)).toEqual([0, SHARE]);
  });

  it("counts nothing to a seat that still holds its own money", async () => {
    const world = await open();
    await bensRefundFails(world);
    await world.chargeRefunded(ctx.db, "deposit", SHARE);
    expect(await countedToSeats(world)).toEqual({ ana: 0, ben: SHARE });
  });

  it("counts nothing to a seat canceled before the payment landed", async () => {
    const world = await open();
    await world.cancel(ctx.db, "ben", () => "refused");
    await world.payOnline(ctx.db, "deposit", WHOLE);
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    await world.refundFailed(ctx.db, "deposit", { id: "re_ben", cents: 1_000 });
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    expect((await world.books(ctx.db)).returnedWithNoSeatCents).toBe(0);
    expect(await countedToSeats(world)).toEqual({ ana: 0, ben: 0 });
  });

  it("stops at the refund's own amount", async () => {
    const world = await open();
    await bothRefundsFail(world, 2_000, SHARE);
    await world.chargeRefunded(ctx.db, "deposit", WHOLE - 5_000 + 2_500);
    expect(await waitingFailures(world)).toEqual([["re_second", 2_500]]);
  });

  it("leaves an ordinary refund to the one seat that paid", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, "deposit", SHARE);
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    expect(await world.books(ctx.db)).toMatchObject({
      seats: { ana: { status: "partly_refunded", heldCents: SHARE - 1_000 } },
      parkedRefundCents: 0,
    });
  });
});
