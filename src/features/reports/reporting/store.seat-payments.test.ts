import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  cancelBooking,
  createBooking,
  createBookingParty,
  moveBooking,
  restoreBooking,
} from "@/db/bookings/bookings";
import {
  markCheckoutPaidBySessionId,
  recordCheckoutPaymentIntent,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { startInput } from "@/db/money/checkouts.test-support";
import {
  countDivesSpentOnBooking,
  countSpendableDives,
  createDivePackage,
} from "@/db/money/dive-packages";
import { applyInvoicePaid, createOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  type OrderLineItemKind,
  orders,
  paymentOperationIntents,
  shops,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { markOwedCancellationReturned } from "@/features/money/owed-cancellation-refunds";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { entriesOf } from "@/lib/platform/typed-record";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";
import { setBookingPayment } from "@/test/seat-payment";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { getMonthlyReport } from "./store";

const ctx = fileScopedShopContext();
const FARE = 10_000;
const DEPOSIT = 3_000;
const BALANCE = FARE - DEPOSIT;
const PARK_FEE = 500;
const DEPOSIT_TAX = 350;
const BALANCE_TAX = 700;
const DEPOSIT_CHARGED = DEPOSIT + PARK_FEE + DEPOSIT_TAX;

let tripId: string;
let seat: string;
let friend: string;
let staff: string;
let opened = 0;

beforeEach(async () => {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  await setShopStripeAccountStatus(db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  await db
    .update(shops)
    .set({
      taxEnabled: true,
      pricesIncludeTax: false,
      passThroughFee: { name: "Park fee", amountCents: PARK_FEE },
    })
    .where(eq(shops.id, shop.id));
  staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Paid in parts",
    startsAt: new Date("2031-08-12T12:00:00Z"),
    endsAt: new Date("2031-08-12T16:00:00Z"),
    capacity: 6,
    priceCents: FARE,
    depositCents: DEPOSIT,
  });
  if (!trip) throw new Error("departure not created");
  tripId = trip.id;
  const party = await createBookingParty(
    db,
    ["Parts Friend", "Parts Payer"].map((fullName) => ({
      actor: "staff" as const,
      shopId: shop.id,
      tripId,
      fullName,
      email: `${fullName.replace(" ", ".").toLowerCase()}@example.com`,
    })),
  );
  if (!party.ok) throw new Error(party.reason);
  const [first, second] = party.bookings;
  if (!first || !second) throw new Error("party is short of seats");
  friend = first.bookingId;
  seat = second.bookingId;
});

function nextPage() {
  const sessionId = `cs_parts_${++opened}`;
  const { provider } = recordingCheckout({
    createCheckoutSession: async () => ({
      status: "created",
      stripeSessionId: sessionId,
      stripeStatus: "open",
      paymentStatus: "unpaid",
      checkoutUrl: `https://checkout.stripe.com/c/pay/${sessionId}`,
      amountTotalCents: null,
      taxAmountCents: null,
      stripeCustomerId: null,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    }),
  });
  return { sessionId, provider };
}

async function settle(stripeSessionId: string, settledTotalCents: number, settledTaxCents: number) {
  advanceClock();
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId,
    settledTotalCents,
    settledTaxCents,
  });
  await recordCheckoutPaymentIntent(ctx.db, {
    stripeSessionId,
    paymentIntentId: `pi_${stripeSessionId}`,
  });
  return stripeSessionId;
}

async function payDeposit(seats = [seat]) {
  const { sessionId, provider } = nextPage();
  const started = await startBookingCheckout(
    ctx.db,
    startInput(ctx.shop.id, tripId, seats),
    provider,
  );
  if (!started.ok) throw new Error(started.reason);
  return settle(sessionId, seats.length * DEPOSIT_CHARGED, seats.length * DEPOSIT_TAX);
}

async function payBalanceOnline() {
  const { sessionId, provider } = nextPage();
  const started = await startBalanceCheckout(
    ctx.db,
    {
      shopId: ctx.shop.id,
      bookingId: seat,
      customerEmail: "parts.payer@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: () => "Rest",
    },
    provider,
  );
  if (!started.ok) throw new Error(started.reason);
  return settle(sessionId, BALANCE + BALANCE_TAX, BALANCE_TAX);
}

function invoicingWithTax(taxCents: number) {
  const stripeInvoiceId = `in_parts_${++opened}`;
  const base = fakeInvoicing();
  return fakeInvoicing({
    createInvoice: async (request) => {
      const result = await base.createInvoice(request);
      return result.status === "created"
        ? { ...result, stripeInvoiceId, taxCents, totalCents: result.totalCents + taxCents }
        : result;
    },
  });
}

async function invoice(lines: Partial<Record<OrderLineItemKind, number>>, taxCents: number) {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
  if (!booking) throw new Error("seat missing");
  const created = await createOrder(
    ctx.db,
    {
      shopId: ctx.shop.id,
      personId: booking.personId,
      bookingId: seat,
      createdByPersonId: staff,
      lineItems: entriesOf(lines).map(([kind, unitAmountCents]) => ({
        kind,
        description: kind,
        quantity: 1,
        unitAmountCents: unitAmountCents ?? 0,
      })),
    },
    invoicingWithTax(taxCents),
  );
  if (!created.ok) throw new Error(created.reason);
  return created.order;
}

type Invoiced = Awaited<ReturnType<typeof invoice>>;

async function payInvoiceOnline(order: Invoiced) {
  advanceClock();
  await applyInvoicePaid(ctx.db, {
    stripeInvoiceId: invoiceIdOf(order),
    amountPaidCents: order.totalCents,
    taxCents: order.taxCents,
  });
  await ctx.db
    .update(orders)
    .set({ stripePaymentIntentId: `pi_${order.id}` })
    .where(eq(orders.id, order.id));
}

async function payInvoiceAtTheDesk(order: Invoiced) {
  advanceClock();
  const paid = await recordPaymentOnOpenOrder(
    ctx.db,
    { shopId: ctx.shop.id, orderId: order.id, actorPersonId: staff, collection: "cash" },
    fakeInvoicing(),
  );
  expect(paid).toMatchObject({ ok: true });
}

async function refundInDashboard(source: string, amountRefundedCents: number) {
  advanceClock();
  const outcome = await recordStripeChargeRefund(ctx.db, {
    stripeAccountId: "acct_test",
    paymentIntentId: `pi_${source}`,
    chargeId: `ch_${source}`,
    amountRefundedCents,
    occurredAt: nowDate(),
  });
  advanceClock();
  return outcome.status;
}

const held = async (bookingId = seat) =>
  (await getBookingPayment(ctx.db, ctx.shop.id, bookingId))?.amountCents;

async function august() {
  const report = await getMonthlyReport(
    ctx.db,
    ctx.shop.id,
    new Date("2031-08-01T00:00:00Z"),
    new Date("2031-09-01T00:00:00Z"),
  );
  const { revenueCents, taxCents, passThroughCents, trips } = report;
  expect(trips.reduce((net, trip) => net + (trip.netCents ?? 0), 0)).toBe(revenueCents);
  return { revenueCents, taxCents, passThroughCents };
}

const WHOLE_FARE = {
  revenueCents: FARE,
  taxCents: DEPOSIT_TAX + BALANCE_TAX,
  passThroughCents: PARK_FEE,
};
const BALANCE_ALONE = { revenueCents: BALANCE, taxCents: BALANCE_TAX, passThroughCents: 0 };
const DEPOSIT_ALONE = {
  revenueCents: DEPOSIT,
  taxCents: DEPOSIT_TAX,
  passThroughCents: PARK_FEE,
};

const payBalance = {
  "a balance page": payBalanceOnline,
  "an online invoice": async () =>
    payInvoiceOnline(await invoice({ trip_fee: BALANCE }, BALANCE_TAX)),
  "an invoice settled in cash": async () =>
    payInvoiceAtTheDesk(await invoice({ trip_fee: BALANCE }, BALANCE_TAX)),
};
const everyBalance = Object.entries(payBalance);

describe("a month's money on a seat paid by a deposit and a balance", () => {
  it("counts the deposit alone until the balance comes in", async () => {
    await payDeposit();
    expect(await august()).toEqual(DEPOSIT_ALONE);
  });

  it.each(everyBalance)("counts each payment once with %s", async (_name, pay) => {
    await payDeposit();
    await pay();
    expect(await held()).toBe(DEPOSIT_CHARGED + BALANCE + BALANCE_TAX);
    expect(await august()).toEqual(WHOLE_FARE);
  });

  it.each(everyBalance)(
    "drops a deposit Stripe gave back beside %s, with its tax and fee",
    async (_name, pay) => {
      const deposit = await payDeposit();
      await pay();
      expect(await refundInDashboard(deposit, DEPOSIT_CHARGED)).toBe("checkout_refunded");
      expect(await held()).toBe(BALANCE + BALANCE_TAX);
      expect(await august()).toEqual(BALANCE_ALONE);
    },
  );

  it("keeps the tax and fee while any of the deposit stays", async () => {
    const deposit = await payDeposit();
    await payBalanceOnline();
    await refundInDashboard(deposit, DEPOSIT_CHARGED - 1_000);
    expect(await august()).toEqual({
      ...WHOLE_FARE,
      revenueCents: FARE - (DEPOSIT_CHARGED - 1_000),
    });
  });

  it("keeps the deposit when the balance is what Stripe gave back", async () => {
    await payDeposit();
    const balance = await payBalanceOnline();
    await refundInDashboard(balance, BALANCE + BALANCE_TAX);
    expect(await august()).toEqual(DEPOSIT_ALONE);
  });

  it("keeps the deposit when the balance's invoice is refunded", async () => {
    await payDeposit();
    const order = await invoice({ trip_fee: BALANCE }, BALANCE_TAX);
    await payInvoiceOnline(order);
    expect(await refundInDashboard(order.id, order.totalCents)).toBe("order_refunded");
    expect(await august()).toEqual(DEPOSIT_ALONE);
  });

  it("takes the tax and fee of every invoice on the seat, whichever came last", async () => {
    await payDeposit();
    await payInvoiceOnline(await invoice({ rental: 2_000, pass_through_fee: 300 }, 200));
    expect(await august()).toEqual({
      revenueCents: DEPOSIT + 2_000,
      taxCents: DEPOSIT_TAX + 200,
      passThroughCents: PARK_FEE + 300,
    });
    await payBalanceOnline();
    expect(await august()).toEqual({
      revenueCents: FARE + 2_000,
      taxCents: DEPOSIT_TAX + BALANCE_TAX + 200,
      passThroughCents: PARK_FEE + 300,
    });
  });

  it("counts cash taken at the desk beside an online deposit once", async () => {
    await payDeposit();
    advanceClock();
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "paid",
      amountCents: DEPOSIT_CHARGED + BALANCE,
      handHeldCents: BALANCE,
      currency: "usd",
      provider: "stripe",
      providerRef: (await getBookingPayment(ctx.db, ctx.shop.id, seat))?.providerRef,
      method: "cash",
    });
    expect(await august()).toEqual({ ...DEPOSIT_ALONE, revenueCents: FARE });
  });
});

it("matches a party deposit's refund to the seat whose balance was settled in cash", async () => {
  const deposit = await payDeposit([seat, friend]);
  await payInvoiceAtTheDesk(await invoice({ trip_fee: BALANCE }, BALANCE_TAX));
  expect(await refundInDashboard(deposit, DEPOSIT_CHARGED)).toBe("checkout_unattributed");

  const [parked] = await listUnattributedRefunds(ctx.db, ctx.shop.id);
  if (!parked) throw new Error("not parked");
  expect(parked.seats.map((entry) => entry.bookingId).sort()).toEqual([seat, friend].sort());
  const matched = await attributeUnattributedRefund(ctx.db, {
    shopId: ctx.shop.id,
    intentId: parked.intentId,
    actorPersonId: staff,
    target: { bookingId: seat },
  });

  expect(matched).toEqual({ status: "attributed", remainingCents: 0 });
  expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
    status: "partly_refunded",
    provider: "cash",
    amountCents: BALANCE + BALANCE_TAX,
  });
  expect(await held(friend)).toBe(DEPOSIT_CHARGED);
  expect(await august()).toEqual(WHOLE_FARE);
});

const DIVES = 10;
const GEAR = 4_000;

const diverOfSeat = async () => {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
  if (!booking) throw new Error("seat missing");
  return booking.personId;
};

async function buyPackage(divesAfter = DIVES) {
  const personId = await diverOfSeat();
  const pkg = await createDivePackage(ctx.db, {
    shopId: ctx.shop.id,
    name: "Prepaid dives",
    diveCount: DIVES,
    priceCents: 90_000,
    scope: "all",
    validUntil: null,
  });
  if (!pkg) throw new Error("package not created");
  const created = await createOrder(
    ctx.db,
    {
      shopId: ctx.shop.id,
      personId,
      createdByPersonId: staff,
      lineItems: [
        {
          kind: "dive_package",
          description: pkg.name,
          quantity: 1,
          unitAmountCents: pkg.priceCents,
          packageId: pkg.id,
        },
      ],
    },
    invoicingWithTax(0),
  );
  if (!created.ok) throw new Error(created.reason);
  await applyInvoicePaid(ctx.db, {
    stripeInvoiceId: invoiceIdOf(created.order),
    amountPaidCents: created.order.totalCents,
  });
  expect(await countSpendableDives(ctx.db, ctx.shop.id, personId)).toBe(divesAfter);
}

async function anotherAugustDay() {
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title: "Another day",
    startsAt: new Date("2031-08-19T12:00:00Z"),
    endsAt: new Date("2031-08-19T16:00:00Z"),
    capacity: 6,
    priceCents: FARE,
    depositCents: DEPOSIT,
  });
  if (!trip) throw new Error("departure not created");
  return trip.id;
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
}

async function cancelSeat() {
  advanceClock();
  await cancelBooking(ctx.db, ctx.shop.id, seat);
  advanceClock();
}

async function rebookSeat() {
  const again = await createBooking(ctx.db, {
    actor: "staff",
    shopId: ctx.shop.id,
    tripId,
    fullName: "Parts Payer",
    email: "parts.payer@example.com",
  });
  expect(again).toMatchObject({ ok: true, bookingId: seat });
  advanceClock();
}

describe("a diver who holds a package on a seat that already holds money", () => {
  it("still pays for a moved seat that holds none, and for one it already paid", async () => {
    await buyPackage();
    const day = await anotherAugustDay();
    await moveTo(day);
    const byPackage = { status: "paid", amountCents: 0, provider: "dive_package" };
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject(byPackage);
    const spent = await countDivesSpentOnBooking(ctx.db, ctx.shop.id, seat);
    expect(spent).toBeGreaterThan(0);

    advanceClock();
    const back = await moveBooking(ctx.db, {
      shopId: ctx.shop.id,
      fromTripId: day,
      toTripId: tripId,
      bookingId: seat,
    });

    expect(back).toMatchObject({ ok: true });
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject(byPackage);
    expect(await countDivesSpentOnBooking(ctx.db, ctx.shop.id, seat)).toBe(spent);
    expect(await countSpendableDives(ctx.db, ctx.shop.id, await diverOfSeat())).toBe(DIVES - spent);
  });

  it("pays for a seat booked again once its money went back", async () => {
    await payDeposit();
    await buyPackage();
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "paid",
      amountCents: 0,
      provider: "dive_package",
    });
    expect(await august()).toEqual({ revenueCents: 0, taxCents: 0, passThroughCents: 0 });
  });
});

async function handBackByHand() {
  const returned = await markOwedCancellationReturned(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: seat,
    personId: staff,
    note: "Handed back in cash",
  });
  expect(returned).toBe("returned");
  advanceClock();
}

async function payCash(amountCents = FARE) {
  await setBookingPayment(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: seat,
    status: "paid",
    amountCents,
    currency: "usd",
    method: "cash",
  });
  advanceClock();
}

const CASH_ALONE = { revenueCents: FARE, taxCents: 0, passThroughCents: 0 };

describe("a seat paid again after its money was handed back", () => {
  it.each([
    ["a checkout", async () => void (await payDeposit())],
    [
      "an invoice",
      async () =>
        payInvoiceOnline(await invoice({ trip_fee: BALANCE, pass_through_fee: 300 }, BALANCE_TAX)),
    ],
  ])("takes nothing off the new cash for %s returned by hand", async (_name, pay) => {
    await pay();
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    await payCash();
    expect(await august()).toEqual(CASH_ALONE);
  });

  it("takes nothing off when the seat was set to unpaid in between", async () => {
    await payDeposit();
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "unpaid",
      currency: "usd",
    });
    advanceClock();
    await payCash();
    expect(await august()).toEqual(CASH_ALONE);
  });

  it("takes only the new invoice's tax and fee off", async () => {
    await payDeposit();
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    await payCash(1_000);
    await payInvoiceOnline(await invoice({ trip_fee: BALANCE }, BALANCE_TAX));
    expect(await august()).toEqual({ ...BALANCE_ALONE, revenueCents: BALANCE + 1_000 });
  });

  it("keeps a friend's half of a shared deposit, tax and fee included", async () => {
    await payDeposit([friend, seat]);
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    await payCash();
    expect(await august()).toEqual({ ...DEPOSIT_ALONE, revenueCents: DEPOSIT + FARE });
  });

  it.each([
    ["checkout", async () => void (await payDeposit())],
    ["invoice", async () => payInvoiceOnline(await invoice({ trip_fee: DEPOSIT }, 0))],
  ])("leaves a returned %s off a package seat that pays for gear", async (_name, pay) => {
    await pay();
    await buyPackage();
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    await payInvoiceAtTheDesk(await invoice({ rental: GEAR }, 0));
    expect(await held()).toBe(GEAR);
    expect(await august()).toEqual({ revenueCents: GEAR, taxCents: 0, passThroughCents: 0 });
  });
});

describe("a seat given everything back whose refund then failed", () => {
  const refundFails = async (source: string, amountCents: number) => {
    const outcome = await recordStripeRefundFailure(ctx.db, {
      stripeAccountId: "acct_test",
      paymentIntentId: `pi_${source}`,
      refund: {
        id: `re_${source}`,
        amountCents,
        currency: "usd",
        status: "failed",
        failureReason: "expired_or_canceled_card",
      },
      occurredAt: nowDate(),
    });
    expect(outcome.status).toBe("reversed");
    advanceClock();
  };

  it("counts the tax and fee of every payment that came back", async () => {
    const deposit = await payDeposit();
    const balance = await payBalanceOnline();
    await refundInDashboard(deposit, DEPOSIT_CHARGED);
    await refundInDashboard(balance, BALANCE + BALANCE_TAX);
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "refunded",
    });
    await refundFails(balance, BALANCE + BALANCE_TAX);
    expect(await august()).toEqual(BALANCE_ALONE);
    await refundFails(deposit, DEPOSIT_CHARGED);
    expect(await august()).toEqual(WHOLE_FARE);
  });

  it("takes the tax and fee off a deposit that came back beside cash taken since", async () => {
    const deposit = await payDeposit();
    await refundInDashboard(deposit, DEPOSIT_CHARGED);
    await payCash(BALANCE);
    await refundFails(deposit, DEPOSIT_CHARGED);
    expect(await held()).toBe(DEPOSIT_CHARGED + BALANCE);
    expect(await august()).toEqual({ ...DEPOSIT_ALONE, revenueCents: FARE });
  });

  it.each(["the deposit", "the balance"])(
    "takes the tax and fee off both payments beside cash taken since, when %s comes back first",
    async (first) => {
      const deposit = await payDeposit();
      const balance = await payBalanceOnline();
      await refundInDashboard(deposit, DEPOSIT_CHARGED);
      await refundInDashboard(balance, BALANCE + BALANCE_TAX);
      await payCash(1_000);
      const backs = [
        () => refundFails(deposit, DEPOSIT_CHARGED),
        () => refundFails(balance, BALANCE + BALANCE_TAX),
      ];
      for (const back of first === "the deposit" ? backs : backs.toReversed()) await back();
      expect(await held()).toBe(1_000 + DEPOSIT_CHARGED + BALANCE + BALANCE_TAX);
      expect(await august()).toEqual({ ...WHOLE_FARE, revenueCents: FARE + 1_000 });
    },
  );

  it("counts them too when staff had also noted the return by hand", async () => {
    const deposit = await payDeposit();
    const order = await invoice({ trip_fee: BALANCE }, 0);
    await payInvoiceOnline(order);
    await refundInDashboard(deposit, DEPOSIT_CHARGED);
    await refundInDashboard(order.id, BALANCE);
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "refunded",
      currency: "usd",
      note: "Card refunds seen in Stripe",
    });
    advanceClock();
    await refundFails(order.id, BALANCE);
    await refundFails(deposit, DEPOSIT_CHARGED);
    expect(await august()).toEqual({ ...DEPOSIT_ALONE, revenueCents: FARE });
  });

  it("known fault, a desk invoice misses the seat: a refund that fails after one still leaves its gear money out", async () => {
    const order = await invoice({ trip_fee: BALANCE }, 0);
    await payInvoiceOnline(order);
    await refundInDashboard(order.id, 1_000);
    await payInvoiceAtTheDesk(await invoice({ rental: GEAR }, 0));
    await refundFails(order.id, 1_000);
    const shopHolds = BALANCE + GEAR;
    const missedBySeat = GEAR;
    expect(await held()).toBe(shopHolds - missedBySeat);
  });
});

describe("a dive package beside money the seat already holds", () => {
  const divesSpent = () => countDivesSpentOnBooking(ctx.db, ctx.shop.id, seat);
  const payment = () => getBookingPayment(ctx.db, ctx.shop.id, seat);
  const cancelAndPutBack = async () => {
    await cancelSeat();
    expect(await restoreBooking(ctx.db, ctx.shop.id, seat)).toBe("restored");
    advanceClock();
  };

  it("spends no dive on a fare paid in cash, however the seat is put back", async () => {
    await buyPackage();
    await cancelAndPutBack();
    expect(await divesSpent()).toBeGreaterThan(0);
    await cancelAndPutBack();
    await payCash();
    const dives = await countSpendableDives(ctx.db, ctx.shop.id, await diverOfSeat());
    await buyPackage(dives + DIVES);
    for (const putBack of [cancelAndPutBack, () => cancelSeat().then(rebookSeat)]) {
      await putBack();
      expect(await payment()).toMatchObject({ status: "paid", amountCents: FARE, provider: null });
      expect(await divesSpent()).toBe(0);
    }
    expect(await august()).toEqual(CASH_ALONE);
  });

  it("spends no dive on a waived fare", async () => {
    await buyPackage();
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "waived",
      currency: "usd",
    });
    await cancelAndPutBack();
    expect(await payment()).toMatchObject({ status: "waived" });
    expect(await divesSpent()).toBe(0);
  });

  it("pays the fare beside money for gear alone, which stays, until the seat is given up", async () => {
    await payInvoiceAtTheDesk(await invoice({ rental: GEAR }, 0));
    expect(await payment()).toMatchObject({ status: "deposit_paid", amountCents: GEAR });
    await buyPackage();
    await cancelAndPutBack();
    expect(await payment()).toMatchObject({ status: "paid", amountCents: GEAR });
    expect(await divesSpent()).toBeGreaterThan(0);
    expect(await august()).toEqual({ revenueCents: GEAR, taxCents: 0, passThroughCents: 0 });

    await cancelSeat();
    expect(await payment()).toMatchObject({ status: "deposit_paid", amountCents: GEAR });
    expect(await divesSpent()).toBe(0);
  });
});

describe("a seat handed back in cash, booked again and paid online", () => {
  it("reads paid and is counted, with nothing for staff to place", async () => {
    await payDeposit();
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    await payDeposit();
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "deposit_paid",
      provider: "stripe",
    });
    expect(await august()).toEqual(DEPOSIT_ALONE);
    await payBalanceOnline();
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({ status: "paid" });
    expect(await august()).toEqual(WHOLE_FARE);
    expect(
      await ctx.db
        .select()
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.status, "started")),
    ).toEqual([]);
  });

  it("still asks for the rest when an invoice handed back had covered it", async () => {
    await payInvoiceOnline(await invoice({ trip_fee: BALANCE }, 0));
    await cancelSeat();
    await handBackByHand();
    await rebookSeat();
    await payDeposit();
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "deposit_paid",
      amountCents: DEPOSIT_CHARGED,
    });
    await payInvoiceOnline(await invoice({ trip_fee: BALANCE }, 0));
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "paid",
      amountCents: DEPOSIT_CHARGED + BALANCE,
    });
  });

  it("still waits for staff when the seat was never booked again", async () => {
    await payDeposit();
    await cancelSeat();
    await handBackByHand();
    await payInvoiceOnline(await invoice({ trip_fee: BALANCE }, 0));
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "refunded",
      amountCents: 0,
    });
  });
});
