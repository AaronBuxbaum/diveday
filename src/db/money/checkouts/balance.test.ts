import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  depositBalanceOf,
  markCheckoutPaidBySessionId,
  startBalanceCheckout,
  startBookingCheckout,
} from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { createOrder } from "@/db/money/orders";
import { fakeInvoicing } from "@/db/money/orders.test-support";
import { getBookingPayment } from "@/db/money/payments";
import { setShopStripeAccountStatus } from "@/db/money/stripe-accounts";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  tripsWithDeleted,
} from "@/db/schema";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { fakeCheckout, recordingCheckout } from "@/test/fakes";
import { countQueries } from "@/test/query-count";
import { setBookingPayment } from "@/test/seat-payment";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { depositBalancesFor } from "./balance";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const PRICE = 18_000;
const DEPOSIT = 5_000;
const BALANCE = PRICE - DEPOSIT;

let made = 0;
/** Session ids that never repeat across the providers one test opens. */
function stripe(overrides: Partial<CheckoutProvider> = {}) {
  const run = ++made;
  return recordingCheckout({
    createCheckoutSession: async (request) => ({
      status: "created",
      stripeSessionId: `cs_balance_${run}`,
      stripeStatus: "open",
      paymentStatus: "unpaid",
      checkoutUrl: `https://checkout.stripe.com/c/pay/cs_balance_${run}`,
      amountTotalCents: request.lineItems.reduce(
        (sum, l) => sum + l.unitAmountCents * l.quantity,
        0,
      ),
      taxAmountCents: null,
      stripeCustomerId: null,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
    }),
    ...overrides,
  });
}

type Ctx = Awaited<ReturnType<typeof checkoutContext>>;
let ctx: Ctx;
let seat: string;

beforeEach(async () => {
  ctx = await checkoutContext();
  await ctx.db
    .update(tripsWithDeleted)
    .set({ depositCents: DEPOSIT })
    .where(eq(tripsWithDeleted.id, ctx.reef.id));
  seat = ctx.bookingIds[0];
});

/** The party's deposit, with the lead's gear on it, paid in full at Stripe. */
async function payDeposit(gearCents = 0) {
  const started = await startBookingCheckout(
    ctx.db,
    {
      ...startInput(ctx.shop.id, ctx.reef.id, ctx.bookingIds),
      gearLines: gearCents
        ? [{ bookingId: seat, description: "Rental gear", amountCents: gearCents }]
        : [],
    },
    stripe().provider,
  );
  if (!started.ok) throw new Error(started.reason);
  await markCheckoutPaidBySessionId(ctx.db, {
    stripeSessionId: started.checkout.stripeSessionId,
    settledTotalCents: started.checkout.totalCents,
  });
  advanceClock();
}

const input = (bookingId = seat) => ({
  shopId: ctx.shop.id,
  bookingId,
  customerEmail: "pat@example.com",
  successUrl: "https://diveday.example/return",
  cancelUrl: "https://diveday.example/cancel",
  describeLine: ({ tripTitle }: { tripTitle: string }) => `REST:${tripTitle}`,
});

const owed = (...args: Parameters<typeof depositBalanceOf>) =>
  depositBalanceOf(...args).then((balance) => balance?.balanceCents ?? null);

describe("what a seat owes after its deposit", () => {
  it("is the fare less the deposit's fare, whatever gear was paid with it", async () => {
    await payDeposit(4_000);
    expect((await getBookingPayment(ctx.db, ctx.shop.id, seat))?.amountCents).toBe(DEPOSIT + 4_000);
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBe(BALANCE);
  });

  it("counts a deposit the desk took by hand", async () => {
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "deposit_paid",
      amountCents: 6_000,
      currency: "usd",
    });
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBe(PRICE - 6_000);
  });

  it("is nothing once the seat reads paid, even below the list price", async () => {
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "paid",
      amountCents: 6_000,
      currency: "usd",
    });
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBeNull();
  });

  it("leaves the balance of a card deposit payable online", async () => {
    await payDeposit();
    expect((await depositBalanceOf(ctx.db, ctx.shop.id, seat))?.deskCollects).toBe(false);
  });

  it("leaves the balance of a hand-marked deposit payable online", async () => {
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "deposit_paid",
      amountCents: 6_000,
      currency: "usd",
    });
    expect((await depositBalanceOf(ctx.db, ctx.shop.id, seat))?.deskCollects).toBe(false);
  });

  it("is nothing once the desk took the whole fare as a deposit", async () => {
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "deposit_paid",
      amountCents: PRICE,
      currency: "usd",
    });
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBeNull();
  });

  it("is unknown once cash was taken beside a card deposit", async () => {
    await payDeposit();
    const card = await getBookingPayment(ctx.db, ctx.shop.id, seat);
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "deposit_paid",
      amountCents: DEPOSIT + 1_000,
      manualHeldCents: 1_000,
      currency: "usd",
      provider: "mixed",
      providerRef: card?.providerRef ?? null,
    });
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBeNull();
  });

  it("is unknown for a hand-marked deposit of no recorded amount", async () => {
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "deposit_paid",
      currency: "usd",
    });
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBeNull();
  });

  it("is unknown for a deposit taken partly by card and partly at the desk", async () => {
    await payDeposit();
    const card = await getBookingPayment(ctx.db, ctx.shop.id, seat);
    await setBookingPayment(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      status: "deposit_paid",
      amountCents: DEPOSIT,
      currency: "usd",
      provider: "mixed",
      providerRef: card?.providerRef,
      manualHeldCents: 1_000,
      method: "cash",
    });
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBeNull();
  });

  it("is nothing before a deposit, for another shop, on a cancelled seat or a cancelled trip", async () => {
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBeNull();
    await payDeposit();
    expect(await owed(ctx.db, "00000000-0000-4000-8000-000000000000", seat)).toBeNull();
    await ctx.db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, seat));
    expect(await owed(ctx.db, ctx.shop.id, seat)).toBeNull();
    const other = ctx.bookingIds[1];
    await ctx.db
      .update(tripsWithDeleted)
      .set({ status: "cancelled", cancelledAt: nowDate() })
      .where(eq(tripsWithDeleted.id, ctx.reef.id));
    expect(await owed(ctx.db, ctx.shop.id, other)).toBeNull();
  });
});

describe("paying the rest online", () => {
  it("charges one seat's balance and moves it to paid, holding both payments", async () => {
    await payDeposit();
    const { requests, provider } = stripe();

    const started = await startBalanceCheckout(ctx.db, input(), provider);

    if (!started.ok) throw new Error(started.reason);
    expect(requests[0]?.lineItems).toEqual([
      { description: `REST:${ctx.reef.title}`, unitAmountCents: BALANCE, quantity: 1 },
    ]);
    expect(started.checkout).toMatchObject({ isDeposit: false, totalCents: BALANCE });

    await markCheckoutPaidBySessionId(ctx.db, {
      stripeSessionId: started.checkout.stripeSessionId,
      settledTotalCents: BALANCE,
    });
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "paid",
      amountCents: PRICE,
    });
    expect(await getBookingPayment(ctx.db, ctx.shop.id, ctx.bookingIds[1])).toMatchObject({
      status: "deposit_paid",
      amountCents: DEPOSIT,
    });
    expect(await startBalanceCheckout(ctx.db, input(), stripe().provider)).toEqual({
      ok: false,
      reason: "already_paid",
    });
  });

  it("hands back the page already open, and replaces it once the price moves", async () => {
    await payDeposit();
    const first = await startBalanceCheckout(ctx.db, input(), stripe().provider);
    advanceClock();
    const second = await startBalanceCheckout(ctx.db, input(), stripe().provider);
    if (!first.ok || !second.ok) throw new Error("not started");
    expect(second).toMatchObject({ reused: true, checkout: { id: first.checkout.id } });

    await ctx.db
      .update(tripsWithDeleted)
      .set({ priceCents: 20_000 })
      .where(eq(tripsWithDeleted.id, ctx.reef.id));
    const third = await startBalanceCheckout(ctx.db, input(), stripe().provider);
    expect(third).toMatchObject({ reused: false, checkout: { totalCents: 15_000 } });
    const [retired] = await ctx.db
      .select({ status: checkoutsOfEitherPurpose.status })
      .from(checkoutsOfEitherPurpose)
      .where(eq(checkoutsOfEitherPurpose.id, first.checkout.id));
    expect(retired?.status).toBe("expired");
  });

  it("asks Stripe for the fare alone, with no gear or fee on the seat", async () => {
    await payDeposit(4_000);
    const started = await startBalanceCheckout(ctx.db, input(), stripe().provider);
    if (!started.ok) throw new Error(started.reason);
    const seats = await ctx.db
      .select()
      .from(checkoutBookingsOfEitherPurpose)
      .where(eq(checkoutBookingsOfEitherPurpose.checkoutId, started.checkout.id));
    expect(seats).toMatchObject([
      { bookingId: seat, tripCents: BALANCE, gearCents: 0, passThroughCents: 0 },
    ]);
  });

  it.each([
    ["Stripe has expired", () => ({ status: "expired" as const })],
    ["runs out this instant", () => ({ expiresAt: nowDate() })],
  ])("does not hand back a page that %s", async (_why, ended) => {
    await payDeposit();
    const first = await startBalanceCheckout(ctx.db, input(), stripe().provider);
    if (!first.ok) throw new Error(first.reason);
    await ctx.db
      .update(checkoutsOfEitherPurpose)
      .set(ended())
      .where(eq(checkoutsOfEitherPurpose.id, first.checkout.id));
    const second = await startBalanceCheckout(ctx.db, input(), stripe().provider);
    expect(second).toMatchObject({ ok: true, reused: false });
  });

  it("opens one page when two taps race", async () => {
    await payDeposit();
    const { requests, provider } = stripe();
    const both = await Promise.all([
      startBalanceCheckout(ctx.db, input(), provider),
      startBalanceCheckout(ctx.db, input(), provider),
    ]);
    expect(requests).toHaveLength(1);
    expect(both.filter((outcome) => outcome.ok)).not.toHaveLength(0);
  });

  it("leaves the deposit standing when Stripe fails, and a second try works", async () => {
    await payDeposit();
    const failing = fakeCheckout({ createCheckoutSession: async () => ({ status: "failed" }) });
    expect(await startBalanceCheckout(ctx.db, input(), failing)).toEqual({
      ok: false,
      reason: "checkout_unavailable",
    });
    expect(await getBookingPayment(ctx.db, ctx.shop.id, seat)).toMatchObject({
      status: "deposit_paid",
    });
    expect((await startBalanceCheckout(ctx.db, input(), stripe().provider)).ok).toBe(true);
  });

  it("refuses a balance the desk has already invoiced, and still says what is owed", async () => {
    await payDeposit();
    const [booking] = await ctx.db.select().from(bookings).where(eq(bookings.id, seat));
    if (!booking) throw new Error("seat missing");
    const invoiced = await createOrder(
      ctx.db,
      {
        shopId: ctx.shop.id,
        personId: booking.personId,
        bookingId: seat,
        createdByPersonId: await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL),
        lineItems: [
          { kind: "trip_fee", description: "Balance", quantity: 1, unitAmountCents: BALANCE },
        ],
      },
      fakeInvoicing(),
    );
    expect(invoiced).toMatchObject({ ok: true });
    expect(await depositBalanceOf(ctx.db, ctx.shop.id, seat)).toMatchObject({
      balanceCents: BALANCE,
      deskCollects: true,
    });
    expect(await startBalanceCheckout(ctx.db, input(), stripe().provider)).toEqual({
      ok: false,
      reason: "already_paid",
    });
    const other = ctx.bookingIds[1];
    expect((await startBalanceCheckout(ctx.db, input(other), stripe().provider)).ok).toBe(true);
  });

  it("refuses when the shop cannot take cards", async () => {
    await payDeposit();
    await setShopStripeAccountStatus(ctx.db, "acct_test", {
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: true,
    });
    expect(await startBalanceCheckout(ctx.db, input(), stripe().provider)).toEqual({
      ok: false,
      reason: "not_connected",
    });
  });
});

it("reads no balances when no seat is asked about", async () => {
  const log = countQueries(await unseededTestDb());
  expect(await depositBalancesFor(log.db, "00000000-0000-4000-8000-000000000000", [])).toEqual(
    new Map(),
  );
  expect(log.count()).toBe(0);
});
