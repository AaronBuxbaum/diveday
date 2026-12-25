import "@/test/harness";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { moveBooking, splitBookingIdentity } from "@/db/bookings/bookings";
import { recheckCollectionReview } from "@/db/money/checkouts/settle";
import { markReconciliationHoldHandled } from "@/db/money/payment-operations";
import { paidTowardFareCents } from "@/db/money/seat-fare";
import { listUnfinished } from "@/db/platform/unfinished";
import { bookingPayments, bookings, paymentOperationIntents } from "@/db/schema";
import { createTrip, moveTrip } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import {
  type ChargeName,
  DEPOSIT_CENTS,
  FARE_CENTS,
  type MoneyWorld,
  openMoneyWorld,
  REST_CENTS,
} from "@/test/seat-money-world";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
const SMALL = 500;

async function fareTakenOn({ seatIds }: MoneyWorld) {
  const [seat] = await ctx.db
    .select({ cents: paidTowardFareCents })
    .from(bookingPayments)
    .innerJoin(bookings, eq(bookings.id, bookingPayments.bookingId))
    .where(eq(bookingPayments.bookingId, seatIds.ana));
  return seat?.cents;
}

async function paymentBlockers(world: MoneyWorld, tripId = world.tripId) {
  await upsertTripRequirements(ctx.db, {
    shopId: world.shopId,
    tripId,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
  });
  const readiness = await getBookingReadiness(ctx.db, world.shopId, world.seatIds.ana);
  return readiness?.blockers.map(({ code }) => code).filter((code) => code.startsWith("payment"));
}

const newDay = async (world: MoneyWorld) => {
  const moved = await moveTrip(
    ctx.db,
    world.shopId,
    world.tripId,
    new Date("2031-08-05T12:00:00Z"),
    { now: nowDate() },
  );
  expect(moved).toMatchObject({ ok: true });
  return world.tripId;
};

const otherDeparture = async (world: MoneyWorld) => {
  const startsAt = new Date("2031-08-06T12:00:00Z");
  const target = await createTrip(ctx.db, {
    shopId: world.shopId,
    title: "Another departure",
    startsAt,
    endsAt: new Date("2031-08-06T16:00:00Z"),
    capacity: 6,
    priceCents: FARE_CENTS,
  });
  if (!target) throw new Error("departure not created");
  const moved = await moveBooking(ctx.db, {
    shopId: world.shopId,
    fromTripId: world.tripId,
    toTripId: target.id,
    bookingId: world.seatIds.ana,
    now: nowDate(),
  });
  expect(moved).toMatchObject({ ok: true });
  return target.id;
};

it.each([
  ["the departure moves to another day", newDay],
  ["the seat moves to another departure", otherDeparture],
])("lands a new invoice payment once cash was handed back and %s", async (_why, change) => {
  const world = await openMoneyWorld(ctx, { seats: ["ana"] });
  await world.takeCash(ctx.db, "ana", "paid", FARE_CENTS);
  expect(await world.handBack(ctx.db, "ana", FARE_CENTS)).toBe(true);
  advanceClock();
  const tripId = await change(world);
  await world.payOnline(ctx.db, "invoice", REST_CENTS);
  const books = await world.books(ctx.db);
  expect(books.seats.ana).toMatchObject({ status: "deposit_paid", heldCents: REST_CENTS });
  expect(books.waitingForDesk).toEqual({});
  expect(await paymentBlockers(world, tripId)).toEqual([]);
});

describe("an old refund that fails after its seat was handed back by hand", () => {
  async function handedBack(name: ChargeName) {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, name, REST_CENTS);
    await world.chargeRefunded(ctx.db, name, SMALL);
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.returnAfterCancel(ctx.db, "ana");
    return world;
  }
  const smallRefundFails = (world: MoneyWorld, name: ChargeName) =>
    world.refundFailed(ctx.db, name, { id: "re_small", cents: SMALL });

  it.each([
    ["balance", "restore"],
    ["balance", "rebook"],
    ["invoice", "restore"],
    ["invoice", "rebook"],
  ] as const)(
    "pays nothing toward a %s seat after %s, and a new deposit lands",
    async (name, reopen) => {
      const world = await handedBack(name);
      await world[reopen](ctx.db, "ana");
      await smallRefundFails(world, name);
      expect((await world.books(ctx.db)).seats.ana).toMatchObject({
        status: "refunded",
        heldCents: 0,
      });
      expect(await paymentBlockers(world)).toEqual(["payment_refunded"]);
      expect(await listUnfinished(ctx.db, world.shopId, "failed_refund")).toMatchObject([
        { amountCents: SMALL },
      ]);

      await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
      const books = await world.books(ctx.db);
      expect(books.waitingForDesk).toEqual({});
      expect(books.seats.ana).toMatchObject({ status: "deposit_paid", heldCents: DEPOSIT_CENTS });
    },
  );

  it.each([
    ["it stays cancelled", async () => {}],
    ["its departure moves to another day", newDay],
  ])("is still owed on the cancelled seat while %s", async (_why, change) => {
    const world = await handedBack("balance");
    advanceClock();
    await change(world);
    await smallRefundFails(world, "balance");
    expect(await listUnfinished(ctx.db, world.shopId, "owed_cancellation_refund")).toMatchObject([
      { bookingId: world.seatIds.ana, amountCents: SMALL },
    ]);
  });
});

describe("an old refund that fails after the rest went back to the card", () => {
  const REST = REST_CENTS - SMALL;
  type Reopen = "restore" | "rebook";

  async function returnedByCardThen(reopen: Reopen) {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, "balance", REST_CENTS);
    await world.chargeRefunded(ctx.db, "balance", SMALL);
    await world.cancel(ctx.db, "ana", () => ({ refundId: "re_rest" }));
    await world[reopen](ctx.db, "ana");
    return world;
  }
  const fails = (world: MoneyWorld, id: string, cents: number) =>
    world.refundFailed(ctx.db, "balance", { id, cents });
  const seatOf = async (world: MoneyWorld) => (await world.books(ctx.db)).seats.ana;

  it.each([
    ["restore", "the small one", [["re_small", SMALL]]],
    ["rebook", "the small one", [["re_small", SMALL]]],
    ["restore", "the rest", [["re_rest", REST]]],
    [
      "restore",
      "both",
      [
        ["re_small", SMALL],
        ["re_rest", REST],
      ],
    ],
  ] as const)("keeps a seat blocked after %s when %s fails", async (reopen, _which, failing) => {
    const world = await returnedByCardThen(reopen);
    for (const [id, cents] of failing) await fails(world, id, cents);
    expect(await seatOf(world)).toMatchObject({ status: "refunded", heldCents: 0 });
    expect(await paymentBlockers(world)).toEqual(["payment_refunded"]);
    const owed = await listUnfinished(ctx.db, world.shopId, "failed_refund");
    expect(owed.reduce((sum, { amountCents }) => sum + amountCents, 0)).toBe(
      failing.reduce((sum, [, cents]) => sum + cents, 0),
    );
  });

  it("adds nothing to the cash the diver paid for the new booking", async () => {
    const world = await returnedByCardThen("restore");
    await world.takeCash(ctx.db, "ana", "deposit_paid", DEPOSIT_CENTS);
    await fails(world, "re_small", SMALL);
    expect(await seatOf(world)).toMatchObject({ status: "deposit_paid", heldCents: DEPOSIT_CENTS });
    expect(await fareTakenOn(world)).toBe(DEPOSIT_CENTS);
  });

  it("puts the money back on a seat that was never booked again", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, "balance", REST_CENTS);
    await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
    await fails(world, "re_all", REST_CENTS);
    expect(await seatOf(world)).toMatchObject({ status: "paid", heldCents: REST_CENTS });
  });

  const rename = async (world: MoneyWorld) => {
    await ctx.db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: "Ana Other" })
      .where(eq(bookings.id, world.seatIds.ana));
    const split = await splitBookingIdentity(ctx.db, {
      shopId: world.shopId,
      bookingId: world.seatIds.ana,
      actorPersonId: await seededStaffPersonId(ctx.db, world.shopId, SEEDED_OWNER_EMAIL),
      fullName: "Ana Other",
      dateOfBirth: "1990-01-01",
    });
    expect(split).toMatchObject({ ok: true });
  };
  it.each([
    ["the departure moved to another day", newDay],
    ["the seat was given its right name", rename],
  ])("puts the money back on a seat nobody cancelled after %s", async (_why, change) => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, "balance", REST_CENTS);
    await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
    advanceClock();
    await change(world);
    await fails(world, "re_all", REST_CENTS);
    expect(await seatOf(world)).toMatchObject({ status: "paid", heldCents: REST_CENTS });
    expect(await paymentBlockers(world)).toEqual([]);
  });

  it.each(["restore", "rebook"] as const)(
    "keeps a seat blocked after %s when the departure then moves to another day",
    async (reopen) => {
      const world = await returnedByCardThen(reopen);
      advanceClock();
      await newDay(world);
      await fails(world, "re_small", SMALL);
      expect(await seatOf(world)).toMatchObject({ status: "refunded", heldCents: 0 });
      expect(await paymentBlockers(world)).toEqual(["payment_refunded"]);
    },
  );

  it("puts back a refund made since the seat was booked again", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.restore(ctx.db, "ana");
    await world.payOnline(ctx.db, "balance", REST_CENTS);
    await world.chargeRefunded(ctx.db, "balance", REST_CENTS);
    await fails(world, "re_all", REST_CENTS);
    expect(await seatOf(world)).toMatchObject({ status: "paid", heldCents: REST_CENTS });
  });

  it("leaves one seat of a party blocked and keeps the money listed", async () => {
    const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
    await world.payOnline(ctx.db, "deposit", 2 * DEPOSIT_CENTS);
    await world.cancel(ctx.db, "ana", () => ({ refundId: "re_ana" }));
    await world.restore(ctx.db, "ana");
    await world.refundFailed(ctx.db, "deposit", { id: "re_ana", cents: DEPOSIT_CENTS });
    const books = await world.books(ctx.db);
    expect(books.seats.ana).toMatchObject({ status: "refunded", heldCents: 0 });
    expect(books.seats.ben).toMatchObject({ status: "deposit_paid", heldCents: DEPOSIT_CENTS });
    expect(books.returnedWithNoSeatCents).toBe(DEPOSIT_CENTS);
    expect(await paymentBlockers(world)).toEqual(["payment_refunded"]);
  });
});

it.each(["balance", "invoice"] as const)(
  "does not read a fare from the %s, handed back by hand, under gear paid for the new booking",
  async (name) => {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, name, REST_CENTS);
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.returnAfterCancel(ctx.db, "ana");
    await world.restore(ctx.db, "ana");
    await world.payForGear(ctx.db);
    expect(await paymentBlockers(world)).toEqual(["payment_due"]);
  },
);

describe("a shared deposit paid after one diver's cash was handed back", () => {
  it.each([
    ["ben", "ana"],
    ["ana", "ben"],
  ] as const)("lands on %s, booked again, and waits only for %s", async (again, gone) => {
    const world = await openMoneyWorld(ctx, { seats: ["ana", "ben"] });
    await world.takeCash(ctx.db, again, "deposit_paid", 2_000);
    await world.cancel(ctx.db, again, () => "refused");
    await world.returnAfterCancel(ctx.db, again);
    await world.restore(ctx.db, again);
    await world.cancel(ctx.db, gone, () => "refused");
    await world.payOnline(ctx.db, "deposit", 2 * DEPOSIT_CENTS);
    const books = await world.books(ctx.db);
    expect(books.waitingForDesk).toEqual({ deposit: DEPOSIT_CENTS });
    expect(books.seats[again]).toMatchObject({ status: "deposit_paid", heldCents: DEPOSIT_CENTS });
  });
});

describe("a payment staff marked handled, settled again after the seat was booked again", () => {
  async function handledThenRebooked(reportedCents: number) {
    const world = await openMoneyWorld(ctx, { seats: ["ana"] });
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.returnAfterCancel(ctx.db, "ana");
    await world.payOnline(ctx.db, "balance", reportedCents);
    const [hold] = await ctx.db
      .select()
      .from(paymentOperationIntents)
      .where(
        and(
          eq(paymentOperationIntents.bookingId, world.seatIds.ana),
          eq(paymentOperationIntents.status, "started"),
        ),
      );
    expect(
      await markReconciliationHoldHandled(ctx.db, {
        shopId: world.shopId,
        holdId: hold?.id ?? "",
        actorPersonId: await seededStaffPersonId(ctx.db, world.shopId, SEEDED_OWNER_EMAIL),
      }),
    ).toBe("handled");
    await world.rebook(ctx.db, "ana");
    return world;
  }
  const stillUnpaid = async (world: MoneyWorld) =>
    expect((await world.books(ctx.db)).seats.ana).toMatchObject({
      status: "refunded",
      heldCents: 0,
    });

  it("leaves the seat unpaid when Stripe repeats the message", async () => {
    const world = await handledThenRebooked(REST_CENTS);
    await world.payOnline(ctx.db, "balance", REST_CENTS);
    await stillUnpaid(world);
  });

  it("leaves the seat unpaid when the monthly re-read finds it", async () => {
    const over = REST_CENTS + SMALL;
    const world = await handledThenRebooked(over);
    await recheckCollectionReview(
      ctx.db,
      world.shopId,
      "usd",
      fakeCheckout({
        retrieveCheckoutSession: async () => ({
          status: "ok",
          session: {
            stripeSessionId: "cs_seat_money_balance",
            checkoutUrl: null,
            expiresAt: nowDate(),
            stripeStatus: "complete",
            paymentStatus: "paid",
            amountTotalCents: over,
            taxAmountCents: 0,
            stripeCustomerId: null,
          },
        }),
      }),
    );
    await stillUnpaid(world);
  });
});
