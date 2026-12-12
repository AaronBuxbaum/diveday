import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import type { PaymentStatus } from "@/db/schema";
import { bookingPaymentEvents, bookings } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { walkAndChart } from "@/test/model-walk";
import {
  BALANCE_CENTS,
  type BalanceSource,
  type CheckoutName,
  DEPOSIT_CENTS,
  type SeatPaidTwice,
  seatPaidByTwoCheckouts,
} from "@/test/seat-paid-by-two-checkouts";

const ctx = fileScopedShopContext();

const PART = 2_000;
const MOST_REFUNDS = 2;
const CHARGED: Record<CheckoutName, number> = { deposit: DEPOSIT_CENTS, balance: BALANCE_CENTS };
const NAMES: readonly CheckoutName[] = ["deposit", "balance"];
const HOLDING: readonly PaymentStatus[] = ["paid", "deposit_paid", "partly_refunded"];

type Refund = { id: string; cents: number; failed: boolean };
type Charge = { captured: number; refunds: readonly Refund[] };
type Stripe = Record<CheckoutName, Charge>;
type Payment = { status: PaymentStatus; amount: number };
type Books = {
  seat: "held" | "cancelled";
  payment: Payment | null;
  trailNamesARefund: boolean;
  refunded: Record<CheckoutName, number>;
  ledger: Record<CheckoutName, number>;
};
type State = { stripe: Stripe; books: Books };

type Step =
  | { kind: "pay" | "replayPay" | "replayRefund" | "refundFails"; name: CheckoutName }
  | { kind: "dashboardRefund"; name: CheckoutName; cents: "rest" | "part" }
  | { kind: "cancel" };

const net = (charge: Charge) =>
  charge.captured - charge.refunds.reduce((total, r) => total + (r.failed ? 0 : r.cents), 0);
const refundedOf = (charge: Charge) => charge.captured - net(charge);
const refundCount = (stripe: Stripe) =>
  stripe.deposit.refunds.length + stripe.balance.refunds.length;

const whole = (charge: Charge) => charge.captured > 0 && net(charge) === charge.captured;

const enabledSteps = (balanceBy: BalanceSource) =>
  function enabledSteps({ stripe, books }: State): Step[] {
    const steps: Step[] = [];
    const balanceFirst = balanceBy === "invoice" && stripe.balance.captured > 0;
    if (stripe.deposit.captured === 0 && (!balanceFirst || whole(stripe.balance))) {
      steps.push({ kind: "pay", name: "deposit" });
    }
    const balanceMayLead = balanceBy === "invoice" && stripe.deposit.captured === 0;
    if (
      stripe.balance.captured === 0 &&
      (whole(stripe.deposit) || balanceMayLead) &&
      books.seat === "held"
    ) {
      steps.push({ kind: "pay", name: "balance" });
    }
    if (books.seat === "held" && stripe.deposit.captured > 0) steps.push({ kind: "cancel" });
    for (const name of NAMES) {
      const charge = stripe[name];
      if (charge.captured === 0) continue;
      steps.push({ kind: "replayPay", name });
      if (refundCount(stripe) < MOST_REFUNDS && net(charge) > 0) {
        steps.push({ kind: "dashboardRefund", name, cents: "rest" });
        if (net(charge) > PART) steps.push({ kind: "dashboardRefund", name, cents: "part" });
      }
      if (charge.refunds.some((refund) => !refund.failed))
        steps.push({ kind: "refundFails", name });
      if (charge.refunds.length > 0) steps.push({ kind: "replayRefund", name });
    }
    return steps;
  };

function stripeAfter(stripe: Stripe, step: Step): Stripe {
  if (step.kind === "cancel" || step.kind === "replayPay" || step.kind === "replayRefund") {
    return stripe;
  }
  const charge = stripe[step.name];
  if (step.kind === "pay")
    return { ...stripe, [step.name]: { ...charge, captured: CHARGED[step.name] } };
  if (step.kind === "dashboardRefund") {
    const cents = step.cents === "rest" ? net(charge) : PART;
    const id = `re_${step.name}_${charge.refunds.length + 1}`;
    return {
      ...stripe,
      [step.name]: { ...charge, refunds: [...charge.refunds, { id, cents, failed: false }] },
    };
  }
  const newest = charge.refunds.findLastIndex((refund) => !refund.failed);
  return {
    ...stripe,
    [step.name]: {
      ...charge,
      refunds: charge.refunds.map((refund, at) =>
        at === newest ? { ...refund, failed: true } : refund,
      ),
    },
  };
}

function seatPaymentFor(stripe: Stripe): Payment | null {
  const gross = stripe.deposit.captured + stripe.balance.captured;
  if (gross === 0) return null;
  const held = net(stripe.deposit) + net(stripe.balance);
  if (held === 0) return { status: "refunded", amount: 0 };
  if (held < gross) return { status: "partly_refunded", amount: held };
  return { status: stripe.balance.captured > 0 ? "paid" : "deposit_paid", amount: held };
}

function modelStep({ stripe, books }: State, step: Step): State {
  const next = stripeAfter(stripe, step);
  const payment = seatPaymentFor(next);
  return {
    stripe: next,
    books: {
      seat: step.kind === "cancel" ? "cancelled" : books.seat,
      payment,
      trailNamesARefund:
        books.trailNamesARefund ||
        payment?.status === "refunded" ||
        payment?.status === "partly_refunded",
      refunded: { deposit: refundedOf(next.deposit), balance: refundedOf(next.balance) },
      ledger: { deposit: net(next.deposit), balance: net(next.balance) },
    },
  };
}

async function realStep(on: AppDb, two: SeatPaidTwice, stripe: Stripe, step: Step) {
  if (step.kind === "cancel") {
    const cancelled = await cancelBooking(on, two.shopId, two.bookingId);
    if (!cancelled.ok) throw new Error(`cancel refused: ${cancelled.reason}`);
    return;
  }
  if (step.kind === "pay" || step.kind === "replayPay") return two.pay(step.name, on);
  const after = stripeAfter(stripe, step);
  if (step.kind === "refundFails") {
    const charge = stripe[step.name];
    const failing = charge.refunds[charge.refunds.findLastIndex((refund) => !refund.failed)];
    if (!failing) throw new Error("no refund left to fail");
    return two.failed(step.name, failing.id, failing.cents, on);
  }
  return two.refunded(step.name, refundedOf(after[step.name]), on);
}

async function readBooks(on: AppDb, two: SeatPaidTwice): Promise<Books> {
  const [seat] = await on
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, two.bookingId));
  const payment = await two.seat(on);
  const trail = await on
    .select({ status: bookingPaymentEvents.status })
    .from(bookingPaymentEvents)
    .where(eq(bookingPaymentEvents.bookingId, two.bookingId));
  return {
    seat: seat?.status === "cancelled" ? "cancelled" : "held",
    payment: payment ? { status: payment.status, amount: payment.amountCents ?? 0 } : null,
    trailNamesARefund: trail.some(
      (event) => event.status === "refunded" || event.status === "partly_refunded",
    ),
    refunded: {
      deposit: await two.refundedOn("deposit", on),
      balance: await two.refundedOn("balance", on),
    },
    ledger: {
      deposit: await two.ledgerOf("deposit", on),
      balance: await two.ledgerOf("balance", on),
    },
  };
}

function expectSeatHoldsTheNet({ stripe, books }: State) {
  const trail = JSON.stringify({ stripe, books });
  const held = books.payment && HOLDING.includes(books.payment.status) ? books.payment.amount : 0;
  expect(held, trail).toBe(net(stripe.deposit) + net(stripe.balance));
  for (const name of NAMES) {
    expect(refundedOf(stripe[name]), trail).toBeLessThanOrEqual(stripe[name].captured);
    expect(books.refunded[name], trail).toBe(refundedOf(stripe[name]));
    expect(books.ledger[name], trail).toBe(net(stripe[name]));
  }
  if (refundedOf(stripe.deposit) + refundedOf(stripe.balance) > 0) {
    expect(books.trailNamesARefund, trail).toBe(true);
  }
}

async function walkTheSeat(balanceBy: BalanceSource) {
  const two = await seatPaidByTwoCheckouts(ctx.db, ctx.shop.id, balanceBy);
  const empty: Charge = { captured: 0, refunds: [] };
  const start: State = {
    stripe: { deposit: empty, balance: empty },
    books: await readBooks(ctx.db, two),
  };
  const { chart: _drawn, ...walk } = await walkAndChart<State, Step, null>(
    {
      db: ctx.db,
      start,
      startReal: null,
      maxDepth: 6,
      steps: enabledSteps(balanceBy),
      check: expectSeatHoldsTheNet,
      take: async (inside, { state }, step) => {
        const expected = modelStep(state, step);
        await realStep(inside, two, state.stripe, step);
        const books = await readBooks(inside, two);
        expect(books, JSON.stringify({ state, step })).toEqual(expected.books);
        return { accepted: true, state: expected, real: null };
      },
    },
    {
      name: `two-checkouts-${balanceBy}`,
      state: ({ books }) => `${books.payment?.status ?? "unpaid"}, seat ${books.seat}`,
      step: (step) => ("name" in step ? `${step.kind} ${step.name}` : step.kind),
    },
  );
  return walk;
}

describe("the money on one seat paid by a deposit checkout and then a balance checkout", () => {
  it("holds exactly what both checkouts captured less what Stripe returned, after every step", async () => {
    expect(await walkTheSeat("checkout")).toMatchInlineSnapshot(`
      {
        "refused": 0,
        "states": 117,
        "steps": 420,
      }
    `);
  }, 120_000);
});

describe("the money on one seat paid by a deposit checkout and an order invoice, in either order", () => {
  it("holds exactly what the checkout and the invoice captured less what Stripe returned, after every step", async () => {
    expect(await walkTheSeat("invoice")).toMatchInlineSnapshot(`
      {
        "refused": 0,
        "states": 135,
        "steps": 482,
      }
    `);
  }, 120_000);
});
