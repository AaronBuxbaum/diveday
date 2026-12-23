import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import {
  markCheckoutPaidBySessionId,
  recordCheckoutPaymentIntent,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { startInput } from "@/db/money/checkouts.test-support";
import { applyInvoicePaid, createOrder, recordPaymentOnOpenOrder } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { getBookingPayment, setBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { bookings, type OrderLineItemKind, orders, shops } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import {
  attributeUnattributedRefund,
  listUnattributedRefunds,
} from "@/features/money/unattributed-refunds";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";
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
    ["Parts Payer", "Parts Friend"].map((fullName) => ({
      actor: "staff" as const,
      shopId: shop.id,
      tripId,
      fullName,
      email: `${fullName.replace(" ", ".").toLowerCase()}@example.com`,
    })),
  );
  if (!party.ok) throw new Error(party.reason);
  [seat, friend] = party.bookings.map((booking) => booking.bookingId) as [string, string];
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

async function invoice(lines: Partial<Record<OrderLineItemKind, number>>, taxCents: number) {
  const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
  if (!booking) throw new Error("seat missing");
  const stripeInvoiceId = `in_parts_${++opened}`;
  const base = fakeInvoicing();
  const created = await createOrder(
    ctx.db,
    {
      shopId: ctx.shop.id,
      personId: booking.personId,
      bookingId: seat,
      createdByPersonId: staff,
      lineItems: Object.entries(lines).map(([kind, unitAmountCents]) => ({
        kind: kind as OrderLineItemKind,
        description: kind,
        quantity: 1,
        unitAmountCents,
      })),
    },
    fakeInvoicing({
      createInvoice: async (request) => {
        const result = await base.createInvoice(request);
        return result.status === "created"
          ? { ...result, stripeInvoiceId, taxCents, totalCents: result.totalCents + taxCents }
          : result;
      },
    }),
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
  expect(trips.map((trip) => trip.netCents)).toEqual([revenueCents]);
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
      manualHeldCents: BALANCE,
      currency: "usd",
      provider: "mixed",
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
