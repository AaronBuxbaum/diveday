import "@/test/harness";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness, upsertTripRequirements } from "@/db/boarding/readiness";
import { cancelBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { listUnfinished } from "@/db/platform/unfinished";
import type { PaymentStatus } from "@/db/schema";
import { bookingPaymentEvents, bookings, tripsWithDeleted } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { walkAndChart } from "@/test/model-walk";
import { type FaultName, type MoneyStep, replayMoney, walkMoney } from "@/test/seat-money-model";
import { FARE_CENTS, openMoneyWorld, type PackageUse } from "@/test/seat-money-world";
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

const ONE = ["ana"] as const;

const EVERY_SOURCE: readonly MoneyStep[] = [
  "pay deposit",
  "pay deposit again",
  "pay balance",
  "pay invoice",
  "pay invoice at the desk",
  "refund deposit rest",
  "refund of deposit fails",
  "refund balance rest",
  "refund of balance fails",
  "refund invoice 2000",
  "refund invoice rest",
  "refund of invoice fails",
  "cash 2000 from ana",
  "cash 1000 back to ana",
  "cancel ana",
  "restore ana",
  "return all to ana by hand",
];

const BESIDE_A_PACKAGE: readonly MoneyStep[] = [
  "pay deposit",
  "pay invoice",
  "pay invoice at the desk",
  "refund deposit rest",
  "refund of deposit fails",
  "cash 2000 from ana",
  "cancel ana",
  "restore ana",
  "return all to ana by hand",
];

describe("the money on one seat, whatever paid it and in whatever order", () => {
  it("adds up to what the shop holds after every step, but for the faults named below", async () => {
    expect(
      await walkMoney(ctx, { seats: ONE, steps: EVERY_SOURCE, maxDepth: 4 }),
    ).toMatchInlineSnapshot(`
      {
        "faults": {
          "a desk invoice misses the seat": 17,
          "a repeated payment message lands a waiting payment twice": 2,
          "a return by hand is dropped while a payment waits": 7,
          "a waiting payment is still listed whole after its refund": 39,
          "a waiting payment's failed refund is lost": 2,
        },
        "states": 462,
        "steps": 809,
      }
    `);
  }, 120_000);

  it("adds up on a seat a dive package already covers", async () => {
    expect(
      await walkMoney(ctx, {
        seats: ONE,
        package: "covers the seat",
        steps: BESIDE_A_PACKAGE,
        maxDepth: 6,
      }),
    ).toMatchInlineSnapshot(`
      {
        "faults": {
          "a desk invoice pays a seat its package paid": 2,
          "a waiting payment is still listed whole after its refund": 6,
        },
        "states": 10,
        "steps": 31,
      }
    `);
  }, 120_000);

  it("adds up for a diver who buys a dive package after booking", async () => {
    expect(
      await walkMoney(ctx, {
        seats: ONE,
        package: "bought after booking",
        steps: BESIDE_A_PACKAGE,
        maxDepth: 5,
      }),
    ).toMatchInlineSnapshot(`
      {
        "faults": {
          "a desk invoice misses the seat": 3,
          "a desk invoice pays a seat its package paid": 7,
          "a failed refund is lost once something else pays the seat": 2,
          "a return by hand is dropped while a payment waits": 10,
          "a waiting payment is still listed whole after its refund": 6,
          "a waiting payment's failed refund is lost": 3,
        },
        "states": 169,
        "steps": 330,
      }
    `);
  }, 120_000);
});

const HANDED_BACK_AND_BOOKED_AGAIN: readonly MoneyStep[] = [
  "pay deposit",
  "pay balance",
  "pay invoice",
  "cash 10000 settles ana",
  "cancel ana",
  "restore ana",
  "rebook ana",
  "return all to ana by hand",
];

describe("the money on a seat handed back by hand and booked again", () => {
  it.each([
    { beside: "no package", dropped: 39 },
    { beside: "a package", package: "bought after booking" as const, dropped: 35 },
  ])(
    "adds up beside $beside, but for the fault named below",
    async ({ dropped, ...input }) => {
      const { faults } = await walkMoney(ctx, {
        seats: ONE,
        steps: HANDED_BACK_AND_BOOKED_AGAIN,
        maxDepth: 6,
        package: input.package,
      });
      expect(faults).toEqual({ "a return by hand is dropped while a payment waits": dropped });
    },
    120_000,
  );
});

const SEAT_FAULTS: readonly {
  fault: FaultName;
  order: readonly MoneyStep[];
  wrong: readonly string[];
  sourcesSay: number;
  package?: PackageUse;
}[] = [
  {
    fault: "a desk invoice misses the seat",
    order: ["pay deposit", "refund deposit rest", "pay invoice at the desk"],
    wrong: ["shop holds 7000, app says 0"],
    sourcesSay: 0,
  },
  {
    fault: "a desk invoice pays a seat its package paid",
    package: "covers the seat",
    order: ["pay invoice at the desk"],
    wrong: ["ana spent 2 dives and is paid by cash"],
    sourcesSay: 7_000,
  },
  {
    fault: "a waiting payment is still listed whole after its refund",
    order: ["pay invoice at the desk", "pay deposit", "refund deposit rest"],
    wrong: ["shop holds 7000, app says 10000", "deposit holds 0, desk is asked about 3000"],
    sourcesSay: 10_000,
  },
  {
    fault: "a waiting payment is still listed whole after its refund",
    order: ["cancel ana", "pay invoice", "refund invoice 2000"],
    wrong: ["shop holds 5000, app says 7000", "invoice holds 5000, desk is asked about 7000"],
    sourcesSay: 7_000,
  },
  {
    fault: "a repeated payment message lands a waiting payment twice",
    order: ["cancel ana", "pay deposit", "restore ana", "pay deposit again"],
    wrong: ["shop holds 3000, app says 6000"],
    sourcesSay: 6_000,
  },
  {
    fault: "a waiting payment's failed refund is lost",
    order: ["cancel ana", "pay deposit", "refund deposit rest", "refund of deposit fails"],
    wrong: ["shop holds 3000, app says 0"],
    sourcesSay: 0,
  },
  {
    fault: "a failed refund is lost once something else pays the seat",
    package: "bought after booking",
    order: [
      "cancel ana",
      "pay deposit",
      "refund deposit rest",
      "restore ana",
      "refund of deposit fails",
    ],
    wrong: ["shop holds 3000, app says 0"],
    sourcesSay: 0,
  },
  {
    fault: "a return by hand is dropped while a payment waits",
    order: ["cash 2000 from ana", "cancel ana", "pay deposit", "return all to ana by hand"],
    wrong: ["shop holds 3000, app says 5000"],
    sourcesSay: 5_000,
  },
];

describe("known faults in one seat's money: a case fails here once its fault is fixed", () => {
  it.each(SEAT_FAULTS)("$fault: $order", async ({ fault, wrong, sourcesSay, ...input }) => {
    expect(await replayMoney(ctx, { seats: ONE, ...input })).toEqual({ fault, wrong, sourcesSay });
  });
});

const SEATS_THAT_ADD_UP: readonly {
  order: readonly MoneyStep[];
  holds: number;
  owedCents?: number;
  package?: PackageUse;
}[] = [
  { order: ["pay deposit", "cash 2000 from ana", "pay invoice at the desk"], holds: 12_000 },
  {
    order: ["cash 2000 from ana", "cancel ana", "pay invoice", "refund invoice rest"],
    holds: 2_000,
  },
  {
    order: ["pay deposit", "refund deposit rest", "cash 2000 from ana", "refund of deposit fails"],
    holds: 5_000,
  },
  {
    order: [
      "pay invoice",
      "refund invoice 2000",
      "cancel ana",
      "return all to ana by hand",
      "refund of invoice fails",
    ],
    holds: 2_000,
  },
  {
    order: ["pay deposit", "cancel ana", "restore ana", "refund of deposit fails"],
    holds: 0,
    owedCents: DEPOSIT_CENTS,
  },
  {
    package: "bought after booking",
    order: [
      "pay deposit",
      "refund deposit rest",
      "cancel ana",
      "restore ana",
      "refund of deposit fails",
    ],
    holds: 0,
    owedCents: DEPOSIT_CENTS,
  },
  {
    package: "bought after booking",
    order: ["pay deposit", "pay invoice", "refund deposit rest", "cancel ana", "restore ana"],
    holds: 7_000,
  },
];

describe("orders of events the seat once lost money on", () => {
  it.each(SEATS_THAT_ADD_UP)("adds up: $order", async ({ holds, owedCents, ...input }) => {
    expect(await replayMoney(ctx, { seats: ONE, ...input })).toEqual({
      fault: null,
      wrong: [],
      sourcesSay: holds,
    });
    if (owedCents === undefined) return;
    expect(await listUnfinished(ctx.db, ctx.shop.id, "failed_refund")).toMatchObject([
      { amountCents: owedCents },
    ]);
  });
});

describe("what a change to how seat money is stored must leave alone", () => {
  const open = () => openMoneyWorld(ctx, { seats: ONE });
  type World = Awaited<ReturnType<typeof open>>;
  const seatOf = async (world: World) => (await world.books(ctx.db)).seats.ana;

  it.each([
    ["deposit_paid", async (world: World) => world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS)],
    ["paid", async (world: World) => world.takeCash(ctx.db, "ana", "paid", FARE_CENTS)],
    [
      "partly_refunded",
      async (world: World) => {
        await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
        await world.chargeRefunded(ctx.db, "deposit", 1_000);
      },
    ],
  ])("lets a %s seat board as far as money goes", async (status, pay) => {
    const world = await open();
    await requirePayment(world);
    expect(await moneyBlockers(world)).toEqual(["payment_due"]);
    await pay(world);
    expect((await seatOf(world))?.status).toBe(status);
    expect(await moneyBlockers(world)).toEqual([]);
  });

  it("keeps a paid seat paid when the trip's price goes up", async () => {
    const world = await open();
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await world.payOnline(ctx.db, "balance", BALANCE_CENTS);
    await ctx.db
      .update(tripsWithDeleted)
      .set({ priceCents: FARE_CENTS * 2 })
      .where(eq(tripsWithDeleted.id, world.tripId));
    await world.payOnline(ctx.db, "balance", BALANCE_CENTS);
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    expect(await seatOf(world)).toMatchObject({ status: "paid", heldCents: FARE_CENTS });
  });

  it("reads paid, not partly refunded, once cash settles a refunded seat", async () => {
    const world = await open();
    await world.payOnline(ctx.db, "balance", BALANCE_CENTS);
    await world.chargeRefunded(ctx.db, "balance", BALANCE_CENTS);
    expect((await seatOf(world))?.status).toBe("refunded");
    await world.takeCash(ctx.db, "ana", "paid", BALANCE_CENTS - 1_000);
    expect(await seatOf(world)).toMatchObject({ status: "paid", heldCents: BALANCE_CENTS - 1_000 });
  });

  it.each([
    [
      "refunded",
      async (world: World) => {
        await world.payOnline(ctx.db, "balance", BALANCE_CENTS);
        await world.chargeRefunded(ctx.db, "balance", BALANCE_CENTS);
      },
    ],
    ["waived", async (world: World) => world.markWithNoMoney(ctx.db, "ana", "waived")],
  ])("holds a late payment for the desk on a %s seat", async (status, end) => {
    const world = await open();
    await end(world);
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    const books = await world.books(ctx.db);
    expect(books.seats.ana).toMatchObject({ status, heldCents: 0 });
    expect(books.waitingForDesk).toEqual({ deposit: DEPOSIT_CENTS });
  });

  it("keeps earlier cash when a blank Paid mark writes off the rest", async () => {
    const world = await open();
    await world.takeCash(ctx.db, "ana", "deposit_paid", PART);
    await world.markWithNoMoney(ctx.db, "ana", "paid");
    expect(await seatOf(world)).toMatchObject({ status: "paid", heldCents: PART });
  });

  it("keeps a hand deposit with no amount unrecorded, never zero", async () => {
    const world = await open();
    await world.markWithNoMoney(ctx.db, "ana", "deposit_paid");
    const [payment] = await ctx.db
      .select({ status: bookingPaymentEvents.status, amount: bookingPaymentEvents.amountCents })
      .from(bookingPaymentEvents)
      .where(eq(bookingPaymentEvents.bookingId, world.seatIds.ana));
    expect(payment).toEqual({ status: "deposit_paid", amount: null });
  });

  it("holds a second online payment for the desk on a partly refunded seat", async () => {
    const world = await open();
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await world.chargeRefunded(ctx.db, "deposit", 1_000);
    await world.payOnline(ctx.db, "balance", BALANCE_CENTS);
    const books = await world.books(ctx.db);
    expect(books.seats.ana).toMatchObject({ status: "partly_refunded", heldCents: PART });
    expect(books.waitingForDesk).toEqual({ balance: BALANCE_CENTS });
  });
});

async function requirePayment({ shopId, tripId }: { shopId: string; tripId: string }) {
  await upsertTripRequirements(ctx.db, {
    shopId,
    tripId,
    requiresWaiver: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    requiresPayment: true,
  });
}

async function moneyBlockers(world: { shopId: string; seatIds: { ana: string } }) {
  const readiness = await getBookingReadiness(ctx.db, world.shopId, world.seatIds.ana);
  return readiness?.blockers.map(({ code }) => code).filter((code) => code.startsWith("payment"));
}
