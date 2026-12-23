import { beforeEach, describe, expect, it } from "vitest";
import { cancelBooking, createBooking, moveBooking, restoreBooking } from "@/db/bookings/bookings";
import {
  countDivesSpentOnBooking,
  countSpendableDives,
  createDivePackage,
} from "@/db/money/dive-packages";
import { applyInvoicePaid, createOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { createTrip } from "@/db/trips/trips";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
const FARE = 10_000;
const GEAR = 4_000;
const DIVES = 10;
const DIVER = { fullName: "Package Payer", email: "package.payer@example.com" };

let tripId: string;
let seat: string;
let personId: string;
let staff: string;
let opened = 0;

type OrderInput = Parameters<typeof createOrder>[1];

async function order(input: Pick<OrderInput, "lineItems" | "bookingId">) {
  const stripeInvoiceId = `in_package_${++opened}`;
  const base = fakeInvoicing();
  const created = await createOrder(
    ctx.db,
    { shopId: ctx.shop.id, personId, createdByPersonId: staff, ...input },
    fakeInvoicing({
      createInvoice: async (request) => {
        const result = await base.createInvoice(request);
        return result.status === "created" ? { ...result, stripeInvoiceId } : result;
      },
    }),
  );
  if (!created.ok) throw new Error(created.reason);
  return created.order;
}

async function anotherDay(plannedDives = 2) {
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title: "Package day",
    plannedDives,
    startsAt: new Date("2031-08-19T12:00:00Z"),
    endsAt: new Date("2031-08-19T16:00:00Z"),
    capacity: 6,
    priceCents: FARE,
  });
  if (!trip) throw new Error("departure not created");
  return trip.id;
}

const book = (onTripId: string) =>
  createBooking(ctx.db, { actor: "staff", shopId: ctx.shop.id, tripId: onTripId, ...DIVER });

beforeEach(async () => {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  tripId = await anotherDay();
  const booked = await book(tripId);
  if (!booked.ok) throw new Error(booked.reason);
  ({ bookingId: seat, personId } = booked);
});

async function buyPackage(diveCount = DIVES) {
  const pkg = await createDivePackage(ctx.db, {
    shopId: ctx.shop.id,
    name: "Prepaid dives",
    diveCount,
    priceCents: 90_000,
    scope: "all",
    validUntil: null,
  });
  if (!pkg) throw new Error("package not created");
  const bought = await order({
    lineItems: [
      {
        kind: "dive_package",
        description: pkg.name,
        quantity: 1,
        unitAmountCents: pkg.priceCents,
        packageId: pkg.id,
      },
    ],
  });
  await applyInvoicePaid(ctx.db, {
    stripeInvoiceId: invoiceIdOf(bought),
    amountPaidCents: bought.totalCents,
  });
}

async function payForGearAtTheDesk() {
  const gear = await order({
    bookingId: seat,
    lineItems: [{ kind: "rental", description: "Gear", quantity: 1, unitAmountCents: GEAR }],
  });
  advanceClock();
  const paid = await recordPaymentOnOpenOrder(
    ctx.db,
    { shopId: ctx.shop.id, orderId: gear.id, actorPersonId: staff, collection: "cash" },
    fakeInvoicing(),
  );
  expect(paid).toMatchObject({ ok: true });
}

async function payCash(amountCents = FARE, manualHeldCents = amountCents) {
  await setBookingPayment(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: seat,
    status: "paid",
    amountCents,
    manualHeldCents,
    currency: "usd",
    method: "cash",
  });
  advanceClock();
}

async function moveTo(toTripId: string) {
  advanceClock();
  const moved = await moveBooking(ctx.db, {
    shopId: ctx.shop.id,
    fromTripId: tripId,
    toTripId,
    bookingId: seat,
  });
  expect(moved).toMatchObject({ ok: true });
  tripId = toTripId;
}

async function cancelSeat() {
  advanceClock();
  await cancelBooking(ctx.db, ctx.shop.id, seat);
  advanceClock();
}

const held = async () => (await getBookingPayment(ctx.db, ctx.shop.id, seat))?.amountCents;

const dives = async () => ({
  spent: await countDivesSpentOnBooking(ctx.db, ctx.shop.id, seat),
  left: await countSpendableDives(ctx.db, ctx.shop.id, personId),
});

const comesBack = [
  ["moved to another day", async () => moveTo(await anotherDay())],
  [
    "put back after a cancel",
    async () => {
      await cancelSeat();
      expect(await restoreBooking(ctx.db, ctx.shop.id, seat)).toBe("restored");
    },
  ],
  [
    "booked again after a cancel",
    async () => {
      await cancelSeat();
      expect(await book(tripId)).toMatchObject({ ok: true, bookingId: seat });
    },
  ],
] as const;

describe("a seat paid with a package and money when it comes back", () => {
  it.each(comesBack)("keeps one dive spent beside cash when %s", async (_name, change) => {
    await buyPackage(1);
    await moveTo(await anotherDay());
    expect(await dives()).toEqual({ spent: 1, left: 0 });
    await payCash(FARE / 2);
    await change();
    expect(await dives()).toEqual({ spent: 1, left: 0 });
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "paid",
      amountCents: FARE / 2,
    });
  });

  it.each(comesBack)("keeps the dives spent beside gear money when %s", async (_name, change) => {
    await buyPackage();
    await moveTo(await anotherDay());
    await payForGearAtTheDesk();
    expect(await dives()).toEqual({ spent: 2, left: DIVES - 2 });
    await change();
    expect(await dives()).toEqual({ spent: 2, left: DIVES - 2 });
    expect(await held()).toBe(GEAR);
  });

  it("spends a dive for the extra tank when a package seat with gear money moves", async () => {
    await buyPackage();
    await moveTo(await anotherDay(1));
    await payForGearAtTheDesk();
    expect(await dives()).toEqual({ spent: 1, left: DIVES - 1 });
    await moveTo(await anotherDay(2));
    expect(await dives()).toEqual({ spent: 2, left: DIVES - 2 });
    expect(await held()).toBe(GEAR);
  });

  it("spends no dive when a seat a package once paid, now paid in cash, moves", async () => {
    await buyPackage(2);
    await moveTo(await anotherDay());
    await payForGearAtTheDesk();
    await cancelSeat();
    const elsewhere = await book(await anotherDay());
    expect(elsewhere).toMatchObject({ ok: true });
    expect(await restoreBooking(ctx.db, ctx.shop.id, seat)).toBe("restored");
    expect(await dives()).toEqual({ spent: 0, left: 0 });
    await payCash(FARE + GEAR, FARE);
    await buyPackage();
    await moveTo(await anotherDay());
    expect(await dives()).toEqual({ spent: 0, left: DIVES });
    expect(await held()).toBe(FARE + GEAR);
  });

  it.each(comesBack)(
    "spends no dive on a fare paid whole in cash when %s",
    async (_name, change) => {
      await payCash();
      await buyPackage(1);
      await change();
      expect(await dives()).toEqual({ spent: 0, left: 1 });
      expect(await held()).toBe(FARE);
    },
  );

  it("spends no more than it gave back when the diver has since bought another package", async () => {
    await buyPackage(1);
    await moveTo(await anotherDay());
    await payCash(FARE / 2);
    await buyPackage();
    await moveTo(await anotherDay());
    expect(await dives()).toEqual({ spent: 1, left: DIVES });
  });

  it("spends none for a seat a package once paid but money pays now", async () => {
    await buyPackage(2);
    await moveTo(await anotherDay());
    await cancelSeat();
    const elsewhere = await book(await anotherDay());
    expect(elsewhere).toMatchObject({ ok: true });
    expect(await restoreBooking(ctx.db, ctx.shop.id, seat)).toBe("restored");
    expect(await dives()).toEqual({ spent: 0, left: 0 });
    await payCash(FARE / 2);
    await buyPackage();
    await cancelSeat();
    expect(await restoreBooking(ctx.db, ctx.shop.id, seat)).toBe("restored");
    expect(await dives()).toEqual({ spent: 0, left: DIVES });
  });

  it.each(comesBack)(
    "leaves part-paid money and a whole package alone when %s",
    async (_name, change) => {
      await payCash(FARE / 2);
      await buyPackage(2);
      await change();
      expect(await dives()).toEqual({ spent: 0, left: 2 });
      expect(await held()).toBe(FARE / 2);
    },
  );

  it("pays for a seat that holds no money", async () => {
    await buyPackage();
    await moveTo(await anotherDay());
    expect(await dives()).toEqual({ spent: 2, left: DIVES - 2 });
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "paid",
      amountCents: 0,
      provider: "dive_package",
    });
  });
});
