import "@/test/harness";
import { and, asc, eq, sum } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import type { PaymentStatus } from "@/db/schema";
import {
  bookingPaymentEvents,
  bookings,
  checkoutsOfEitherPurpose,
  collectionEntries,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import {
  refundCancelledSeat,
  refundOwedCancellationByCard,
} from "@/features/money/owed-cancellation-refunds";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import { paymentTransitionAllowed } from "@/lib/money/payment-transition";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { walkEveryState } from "@/test/model-walk";
import { type FaultName, type MoneyStep, replayMoney, walkMoney } from "@/test/seat-money-model";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "./checkouts";
import { getBookingPayment } from "./payments";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

const ctx = fileScopedShopContext();

const PRICE = 10_000;
const PART = 4_000;
const ACCOUNT = "acct_model";
const INTENT = "pi_model";
const DEPARTS = new Date("2031-08-02T12:00:00Z");
const INSIDE_WINDOW = new Date("2031-07-01T12:00:00Z");
const PAST_DEADLINE = new Date("2031-08-01T12:00:00Z");
const MOST_REFUNDS = 3;
const STATUSES_HOLDING_MONEY: readonly PaymentStatus[] = [
  "paid",
  "deposit_paid",
  "partly_refunded",
];

type StripeRefund = { id: string; cents: number; failed: boolean };
type Stripe = { captured: number; refunds: readonly StripeRefund[] };

type Payment = { status: PaymentStatus; amount: number };

type Books = {
  seat: "held" | "cancelled";
  owed: string | null;
  payment: Payment | null;
  trailNamesARefund: boolean;
  checkout: { status: string; refunded: number };
  ledger: { checkout: number; booking: number };
};

type State = { stripe: Stripe; books: Books };

type Step =
  | { kind: "pay" | "replayPay" | "replayRefund" | "refundFails" | "staffRefundsByCard" }
  | { kind: "cancel"; when: "inWindow" | "pastDeadline"; card: "refunds" | "declines" }
  | { kind: "dashboardRefund"; cents: "rest" | "part" };

type World = { shopId: string; bookingId: string; checkoutId: string; sessionId: string };

const netAtStripe = (stripe: Stripe) =>
  stripe.captured -
  stripe.refunds.reduce((total, refund) => total + (refund.failed ? 0 : refund.cents), 0);

function enabledSteps(state: State): Step[] {
  const { stripe, books } = state;
  const steps: Step[] = [];
  if (stripe.captured === 0) steps.push({ kind: "pay" });
  else steps.push({ kind: "replayPay" });
  if (books.seat === "held" && stripe.captured > 0) {
    for (const when of ["inWindow", "pastDeadline"] as const) {
      for (const card of ["refunds", "declines"] as const)
        steps.push({ kind: "cancel", when, card });
    }
  } else if (books.seat === "cancelled") {
    steps.push({ kind: "staffRefundsByCard" });
  }
  if (stripe.refunds.length < MOST_REFUNDS && netAtStripe(stripe) > 0) {
    steps.push({ kind: "dashboardRefund", cents: "rest" });
    if (netAtStripe(stripe) > PART) steps.push({ kind: "dashboardRefund", cents: "part" });
  }
  if (stripe.refunds.some((refund) => !refund.failed)) steps.push({ kind: "refundFails" });
  if (stripe.refunds.length > 0) steps.push({ kind: "replayRefund" });
  return steps;
}

function stripeCard(stripe: Stripe, answer: "refunds" | "declines", asked: { cents?: number }) {
  const id = `re_${stripe.refunds.length + 1}`;
  const provider: CheckoutProvider = fakeCheckout({
    async refundCheckoutSession(_account, _session, _key, amountCents) {
      asked.cents = amountCents;
      return answer === "refunds" ? { status: "refunded", refundId: id } : { status: "failed" };
    },
  });
  return { id, provider };
}

const sourceLookup = (sessionId: string) => ({
  findSource: async () => ({ status: "checkout_session" as const, stripeSessionId: sessionId }),
});

async function tellRefunded(db: AppDb, world: World, stripe: Stripe) {
  advanceClock();
  await recordStripeChargeRefund(
    db,
    {
      stripeAccountId: ACCOUNT,
      paymentIntentId: INTENT,
      chargeId: "ch_model",
      amountRefundedCents: stripe.captured - netAtStripe(stripe),
      occurredAt: nowDate(),
    },
    sourceLookup(world.sessionId),
  );
}

async function realStep(db: AppDb, world: World, stripe: Stripe, step: Step): Promise<Stripe> {
  if (step.kind === "pay" || step.kind === "replayPay") {
    await markCheckoutPaidBySessionId(db, {
      stripeSessionId: world.sessionId,
      settledTotalCents: PRICE,
      settledTaxCents: 0,
    });
    return { ...stripe, captured: PRICE };
  }
  if (step.kind === "cancel" || step.kind === "staffRefundsByCard") {
    const asked: { cents?: number } = {};
    const card = stripeCard(stripe, step.kind === "cancel" ? step.card : "refunds", asked);
    if (step.kind === "cancel") {
      const now = step.when === "inWindow" ? INSIDE_WINDOW : PAST_DEADLINE;
      const cancelled = await cancelBooking(db, world.shopId, world.bookingId, { now });
      if (!cancelled.ok) throw new Error(`cancel refused: ${cancelled.reason}`);
      await refundCancelledSeat(
        db,
        { shopId: world.shopId, bookingId: world.bookingId, by: "shop", now },
        card.provider,
      );
    } else {
      await refundOwedCancellationByCard(
        db,
        { shopId: world.shopId, bookingId: world.bookingId },
        card.provider,
      );
    }
    if (asked.cents === undefined || (step.kind === "cancel" && step.card === "declines")) {
      return stripe;
    }
    return {
      ...stripe,
      refunds: [...stripe.refunds, { id: card.id, cents: asked.cents, failed: false }],
    };
  }
  if (step.kind === "dashboardRefund") {
    const cents = step.cents === "rest" ? netAtStripe(stripe) : PART;
    const next = {
      ...stripe,
      refunds: [...stripe.refunds, { id: `re_${stripe.refunds.length + 1}`, cents, failed: false }],
    };
    await tellRefunded(db, world, next);
    return next;
  }
  if (step.kind === "replayRefund") {
    await tellRefunded(db, world, stripe);
    return stripe;
  }
  const newest = stripe.refunds.findLastIndex((refund) => !refund.failed);
  const failing = stripe.refunds[newest];
  if (!failing) throw new Error("no refund left to fail");
  advanceClock();
  await recordStripeRefundFailure(
    db,
    {
      stripeAccountId: ACCOUNT,
      paymentIntentId: INTENT,
      refund: {
        id: failing.id,
        amountCents: failing.cents,
        currency: "usd",
        status: "failed",
        failureReason: "expired_or_canceled_card",
      },
      occurredAt: nowDate(),
    },
    sourceLookup(world.sessionId),
  );
  return {
    ...stripe,
    refunds: stripe.refunds.map((refund, at) =>
      at === newest ? { ...refund, failed: true } : refund,
    ),
  };
}

async function readBooks(db: AppDb, world: World): Promise<Books> {
  const [seat] = await db
    .select({ status: bookings.status, owed: bookings.cancellationRefundOwedReason })
    .from(bookings)
    .where(eq(bookings.id, world.bookingId));
  const [checkout] = await db
    .select({
      status: checkoutsOfEitherPurpose.status,
      refunded: checkoutsOfEitherPurpose.refundedCents,
    })
    .from(checkoutsOfEitherPurpose)
    .where(eq(checkoutsOfEitherPurpose.id, world.checkoutId));
  if (!seat || !checkout) throw new Error("model rows vanished");
  const payment = await getBookingPayment(db, world.shopId, world.bookingId);
  const trail = await db
    .select({ status: bookingPaymentEvents.status })
    .from(bookingPaymentEvents)
    .where(eq(bookingPaymentEvents.bookingId, world.bookingId));
  const ledgerOf = async (sourceType: "checkout" | "booking", sourceId: string) => {
    const [row] = await db
      .select({ cents: sum(collectionEntries.amountCents) })
      .from(collectionEntries)
      .where(
        and(eq(collectionEntries.sourceType, sourceType), eq(collectionEntries.sourceId, sourceId)),
      );
    return Number(row?.cents ?? 0);
  };
  return {
    seat: seat.status === "cancelled" ? "cancelled" : "held",
    owed: seat.owed,
    payment: payment ? { status: payment.status, amount: payment.amountCents ?? 0 } : null,
    trailNamesARefund: trail.some(
      (event) => event.status === "refunded" || event.status === "partly_refunded",
    ),
    checkout,
    ledger: {
      checkout: await ledgerOf("checkout", world.checkoutId),
      booking: await ledgerOf("booking", world.bookingId),
    },
  };
}

async function openWorld(): Promise<World> {
  const { db, shop } = ctx;
  await upsertShopStripeAccount(db, shop.id, ACCOUNT);
  await setShopStripeAccountStatus(db, ACCOUNT, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Refund model departure",
    startsAt: DEPARTS,
    endsAt: new Date(DEPARTS.getTime() + 4 * 3_600_000),
    capacity: 4,
  });
  if (!trip) throw new Error("model departure not created");
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: PRICE, cancellationWindowHours: 48 })
    .where(eq(tripsWithDeleted.id, trip.id));
  const seated = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Refund Model Diver",
    email: "refund.model@example.com",
  });
  if (!seated.ok) throw new Error("model seat not booked");
  const started = await startBookingCheckout(
    db,
    {
      shopId: shop.id,
      tripId: trip.id,
      bookingIds: [seated.bookingId],
      customerEmail: "refund.model@example.com",
      successUrl: "https://diveday.example/return",
      cancelUrl: "https://diveday.example/cancel",
      describeLine: ({ tripTitle }) => tripTitle,
    },
    fakeCheckout(),
  );
  if (!started.ok) throw new Error("model checkout not opened");
  const [checkout] = await db
    .update(checkoutsOfEitherPurpose)
    .set({ stripePaymentIntentId: INTENT })
    .where(eq(checkoutsOfEitherPurpose.id, started.checkout.id))
    .returning({
      id: checkoutsOfEitherPurpose.id,
      sessionId: checkoutsOfEitherPurpose.stripeSessionId,
    });
  if (!checkout) throw new Error("model checkout missing");
  return {
    shopId: shop.id,
    bookingId: seated.bookingId,
    checkoutId: checkout.id,
    sessionId: checkout.sessionId,
  };
}

const refundedAtStripe = (stripe: Stripe) => stripe.captured - netAtStripe(stripe);
const holdsMoney = (payment: Payment | null) =>
  payment !== null && STATUSES_HOLDING_MONEY.includes(payment.status);
const heldOnSeat = (payment: Payment | null) => (holdsMoney(payment) ? (payment?.amount ?? 0) : 0);

function seatPaymentFor(stripe: Stripe): Payment {
  const net = netAtStripe(stripe);
  if (net === 0) return { status: "refunded", amount: 0 };
  return { status: net === stripe.captured ? "paid" : "partly_refunded", amount: net };
}

function stripeAfterCard(stripe: Stripe, cents: number): Stripe {
  return {
    ...stripe,
    refunds: [...stripe.refunds, { id: `re_${stripe.refunds.length + 1}`, cents, failed: false }],
  };
}

function modelStep(state: State, step: Step): State {
  const { stripe, books } = state;
  const settle = (nextStripe: Stripe, change: Partial<Books> = {}): State => {
    const changed = { ...books, ...change };
    const payment = changed.payment === null ? null : seatPaymentFor(nextStripe);
    const completed = changed.checkout.status === "completed";
    return {
      stripe: nextStripe,
      books: {
        ...changed,
        payment,
        trailNamesARefund:
          books.trailNamesARefund ||
          (payment !== null &&
            (payment.status === "refunded" || payment.status === "partly_refunded")),
        checkout: {
          status: changed.checkout.status,
          refunded: completed ? refundedAtStripe(nextStripe) : 0,
        },
        ledger: { checkout: completed ? netAtStripe(nextStripe) : 0, booking: 0 },
      },
    };
  };
  if (step.kind === "pay") {
    const paid = { ...stripe, captured: PRICE };
    return settle(paid, {
      checkout: { status: "completed", refunded: 0 },
      payment: books.seat === "held" ? seatPaymentFor(paid) : null,
    });
  }
  if (step.kind === "replayPay" || step.kind === "replayRefund") return state;
  if (step.kind === "cancel") {
    const cancelled: Partial<Books> = { seat: "cancelled" };
    if (!holdsMoney(books.payment) || step.when === "pastDeadline")
      return settle(stripe, cancelled);
    if (step.card === "declines")
      return settle(stripe, { ...cancelled, owed: books.owed ?? "refund_failed" });
    return settle(stripeAfterCard(stripe, heldOnSeat(books.payment)), cancelled);
  }
  if (step.kind === "staffRefundsByCard") {
    const card = heldOnSeat(books.payment);
    return settle(card > 0 ? stripeAfterCard(stripe, card) : stripe, { owed: null });
  }
  if (step.kind === "dashboardRefund") {
    const cents = step.cents === "rest" ? netAtStripe(stripe) : PART;
    return settle(stripeAfterCard(stripe, cents));
  }
  const newest = stripe.refunds.findLastIndex((refund) => !refund.failed);
  return settle({
    ...stripe,
    refunds: stripe.refunds.map((refund, at) =>
      at === newest ? { ...refund, failed: true } : refund,
    ),
  });
}

function expectMoneyAgrees(state: State, latePaymentPinned: boolean) {
  const { stripe, books } = state;
  const trail = JSON.stringify(state);
  const net = netAtStripe(stripe);
  expect(refundedAtStripe(stripe), trail).toBeLessThanOrEqual(stripe.captured);
  expect(net, trail).toBeGreaterThanOrEqual(0);
  expect(books.ledger.booking, trail).toBe(0);
  if (books.checkout.status === "completed") {
    expect(books.checkout.refunded, trail).toBe(refundedAtStripe(stripe));
    expect(books.ledger.checkout, trail).toBe(net);
  } else {
    expect(books.ledger.checkout, trail).toBe(0);
  }
  const lateOnACancelledSeat =
    latePaymentPinned &&
    stripe.captured > 0 &&
    books.seat === "cancelled" &&
    books.payment === null;
  if (!lateOnACancelledSeat) expect(heldOnSeat(books.payment), trail).toBe(net);
  if (books.payment?.status === "partly_refunded") {
    expect(books.payment.amount, trail).toBeGreaterThan(0);
    expect(books.payment.amount, trail).toBeLessThan(stripe.captured);
  }
  if (books.seat === "cancelled" && holdsMoney(books.payment))
    expect(net, trail).toBeGreaterThan(0);
  if (refundedAtStripe(stripe) > 0) {
    expect(books.trailNamesARefund, trail).toBe(!lateOnACancelledSeat);
  }
}

type TrailEvent = { status: PaymentStatus; operation: string; amount: number | null };

const RECEIPTS = ["checkout_settled", "order_settled", "manual_mark"];
const heldBy = (event: TrailEvent) =>
  STATUSES_HOLDING_MONEY.includes(event.status) ? (event.amount ?? 0) : 0;

async function readTrail(db: AppDb, world: World): Promise<TrailEvent[]> {
  return db
    .select({
      status: bookingPaymentEvents.status,
      operation: bookingPaymentEvents.operation,
      amount: bookingPaymentEvents.amountCents,
    })
    .from(bookingPaymentEvents)
    .where(eq(bookingPaymentEvents.bookingId, world.bookingId))
    .orderBy(asc(bookingPaymentEvents.seq));
}

function expectEveryMoveAllowed(before: number, trail: readonly TrailEvent[], context: string) {
  for (let at = Math.max(before, 1); at < trail.length; at += 1) {
    const from = trail[at - 1];
    const to = trail[at];
    if (!from || !to || to.operation === "refund_failed") continue;
    const move = `${context} ${from.status} -> ${to.status} by ${to.operation}`;
    if (!RECEIPTS.includes(to.operation)) {
      expect(heldBy(to), move).toBeLessThanOrEqual(heldBy(from));
      continue;
    }
    const by = to.operation === "manual_mark" ? "hand" : "provider";
    expect(
      paymentTransitionAllowed(
        { status: from.status, provider: "stripe" },
        { status: to.status },
        by,
      ),
      move,
    ).toBe(true);
  }
}

async function walkTheSeat(seatedAtStart: boolean) {
  const world = await openWorld();
  if (!seatedAtStart) {
    const cancelled = await cancelBooking(ctx.db, world.shopId, world.bookingId, {
      now: INSIDE_WINDOW,
    });
    if (!cancelled.ok) throw new Error("model seat not cancelled");
  }
  const start: State = {
    stripe: { captured: 0, refunds: [] },
    books: await readBooks(ctx.db, world),
  };
  return walkEveryState<State, Step, number>({
    db: ctx.db,
    start,
    startReal: 0,
    maxDepth: 6,
    steps: enabledSteps,
    check: (state) => expectMoneyAgrees(state, !seatedAtStart),
    take: async (inside, { state, real: trailLength }, step) => {
      const expected = modelStep(state, step);
      const stripe = await realStep(inside, world, state.stripe, step);
      const books = await readBooks(inside, world);
      const trail = await readTrail(inside, world);
      const context = JSON.stringify({ state, step });
      expect({ stripe, books }, context).toEqual(expected);
      expectEveryMoveAllowed(trailLength, trail, context);
      if (step.kind === "replayPay" || step.kind === "replayRefund") {
        expect(trail.length, context).toBe(trailLength);
      }
      return { accepted: true, state: expected, real: trail.length };
    },
  });
}

describe("the money on one seat paid through a Stripe checkout, in every reachable state", () => {
  it("agrees with Stripe on the seat, the checkout and the ledger after every pay, cancel, refund and failure", async () => {
    expect(await walkTheSeat(true)).toMatchInlineSnapshot(`
      {
        "refused": 0,
        "states": 125,
        "steps": 419,
      }
    `);
  }, 120_000);

  it("keeps a payment that lands after the seat was cancelled on the checkout alone, held for the desk", async () => {
    expect(await walkTheSeat(false)).toMatchInlineSnapshot(`
      {
        "refused": 0,
        "states": 48,
        "steps": 132,
      }
    `);
  }, 120_000);
});

const PAIR = ["ana", "ben"] as const;

const GROUP_STEPS: readonly MoneyStep[] = [
  "pay deposit",
  "pay deposit again",
  "pay balance",
  "pay invoice",
  "pay invoice at the desk",
  "refund deposit 2000",
  "refund deposit rest",
  "refund of deposit fails",
  "match refund to ana",
  "match refund to ben",
  "cash 2000 from ana",
  "cash 7000 settles ben",
  "cancel ana",
  "cancel ben",
  "restore ana",
];

describe("the money on two seats that share a deposit, whatever pays the rest", () => {
  it("adds up to what the shop holds after every step, but for the faults named below", async () => {
    expect(
      await walkMoney(ctx, { seats: PAIR, steps: GROUP_STEPS, maxDepth: 4 }),
    ).toMatchInlineSnapshot(`
      {
        "faults": {
          "a desk invoice misses the seat": 17,
          "a parked refund is taken off early": 27,
          "a repeated group refund is not parked": 2,
          "a repeated payment message lands a waiting payment twice": 2,
          "a waiting invoice is counted on the seat too": 2,
          "a waiting payment is still listed whole after its refund": 14,
        },
        "states": 719,
        "steps": 1350,
      }
    `);
  }, 120_000);
});

const GROUP_FAULTS: readonly {
  fault: FaultName;
  order: readonly MoneyStep[];
  wrong: string;
  sourcesSay: number;
}[] = [
  {
    fault: "a parked refund is taken off early",
    order: ["pay deposit", "refund deposit rest", "pay balance"],
    wrong: "shop holds 7000, app says 4000",
    sourcesSay: 7_000,
  },
  {
    fault: "a repeated group refund is not parked",
    order: ["pay deposit", "refund deposit 2000", "refund of deposit fails", "refund deposit 2000"],
    wrong: "shop holds 4000, app says 6000",
    sourcesSay: 6_000,
  },
  {
    fault: "a failed group refund stays listed after it is made again",
    order: [
      "cancel ana",
      "pay deposit",
      "refund deposit rest",
      "refund of deposit fails",
      "refund deposit 2000",
    ],
    wrong: "shop holds 4000, app says 6000",
    sourcesSay: 6_000,
  },
  {
    fault: "a parked refund outlives the money",
    order: [
      "cancel ana",
      "cancel ben",
      "pay deposit",
      "refund deposit 2000",
      "refund deposit rest",
    ],
    wrong: "shop holds 0, app says -2000",
    sourcesSay: -2_000,
  },
];

describe("known faults in a group's money: a case fails here once its fault is fixed", () => {
  it.each(GROUP_FAULTS)("$fault", async ({ fault, order, wrong, sourcesSay }) => {
    expect(await replayMoney(ctx, { seats: PAIR, order })).toEqual({
      fault,
      wrong: [wrong],
      sourcesSay,
    });
  });
});
