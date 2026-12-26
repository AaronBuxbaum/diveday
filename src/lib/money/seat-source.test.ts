import { describe, expect, it } from "vitest";
import {
  handedBackBy,
  handTakings,
  namesReceipt,
  paidByDives,
  receiptColumns,
  receiptHeldCents,
  receiptId,
  returnedCents,
  type SeatSourceLine,
  seatAmountCents,
  seatHeldCents,
  sourceId,
  sourceLine,
  statusAfterFailedRefund,
  totalCents,
} from "./seat-source";

const CHECKOUT = { checkoutId: "checkout-1" };
const ORDER = { orderId: "order-1" };
describe("receiptHeldCents", () => {
  it.each([
    ["a settlement states the figure, whatever was held", { holds: 7_000 }, 3_000, 7_000],
    ["a refund takes its amount off", { gaveBack: 2_000 }, 7_000, 5_000],
    ["a refund never leaves less than nothing", { gaveBack: 2_000 }, 0, 0],
    ["a failed refund puts its amount back", { tookBack: 2_000 }, 5_000, 7_000],
    [
      "a failed refund after a return by hand puts back only its own",
      { tookBack: 2_000 },
      0,
      2_000,
    ],
  ])("%s", (_why, change, before, after) => {
    expect(receiptHeldCents({ from: CHECKOUT, ...change }, before)).toBe(after);
  });
});

describe("receiptColumns", () => {
  it("names a checkout or an order, never both", () => {
    expect(receiptColumns(CHECKOUT)).toEqual({
      sourceKind: "checkout",
      checkoutId: "checkout-1",
      orderId: null,
    });
    expect(receiptColumns(ORDER)).toEqual({
      sourceKind: "order",
      checkoutId: null,
      orderId: "order-1",
    });
  });
});

describe("namesReceipt", () => {
  it("tells a receipt from a source that has none", () => {
    expect(namesReceipt({ from: ORDER, holds: 1 })).toBe(true);
    expect(namesReceipt({ from: "hand", holds: 1 })).toBe(false);
  });
});

describe("sourceLine", () => {
  const none = { checkoutId: null, orderId: null };

  it("takes a receipt's change off what it held before", () => {
    expect(sourceLine({ from: ORDER, gaveBack: 2_000 }, "partly_refunded", 7_000)).toEqual({
      ...receiptColumns(ORDER),
      sourceHeldCents: 5_000,
    });
  });

  it.each([
    ["cash that settles the seat", "paid" as const, 9_000, 9_000],
    ["a blank Paid mark beside a card payment", "paid" as const, 0, 0],
    ["cash all handed back", "refunded" as const, 0, 0],
    ["a refund of money nobody stated", "refunded" as const, null, 0],
    ["a deposit of a stated amount", "deposit_paid" as const, 2_000, 2_000],
    ["a deposit nobody stated the amount of", "deposit_paid" as const, null, null],
  ])("holds by hand: %s", (_why, status, holds, sourceHeldCents) => {
    expect(sourceLine({ from: "hand", holds }, status, 400)).toEqual({
      ...none,
      sourceKind: "hand",
      sourceHeldCents,
    });
  });

  it.each([
    ["unpaid", "unpaid" as const, 9_000],
    ["waived", "waived" as const, 9_000],
    ["paid with no amount", "paid" as const, null],
  ])("starts the seat's sources again when a hand marks it %s", (_why, status, holds) => {
    expect(sourceLine({ from: "hand", holds }, status, 0)).toEqual({
      ...none,
      sourceKind: "decision",
      sourceHeldCents: 0,
    });
  });

  it.each(["dive_package", "trip_credit", "decision"] as const)(
    "holds no money from %s",
    (from) => {
      expect(sourceLine({ from }, "paid", 9_000)).toEqual({
        ...none,
        sourceKind: from,
        sourceHeldCents: 0,
      });
    },
  );
});

describe("seatAmountCents", () => {
  const line = (
    sourceKind: "hand" | "decision" | "dive_package",
    sourceHeldCents: number | null,
  ) => ({ sourceKind, checkoutId: null, orderId: null, sourceHeldCents });
  const card = { ...receiptColumns(CHECKOUT), sourceHeldCents: 3_000 };

  it.each([
    ["adds cash to the card payment", [line("hand", 7_000), card] as const, "paid", 10_000],
    [
      "keeps gear money under a package dive",
      [line("dive_package", 0), card] as const,
      "paid",
      3_000,
    ],
    ["is nothing once refunded", [line("hand", 0)] as const, "refunded", 0],
    [
      "is nothing once all of it was handed back",
      [line("decision", 0), card] as const,
      "refunded",
      0,
    ],
    ["is not stated by a write-off", [line("decision", 0), card] as const, "paid", null],
    ["is not stated by a blank deposit", [line("hand", null)] as const, "deposit_paid", null],
    ["is not stated by dives given back", [line("dive_package", 0)] as const, "unpaid", null],
  ] as const)("%s", (_why, entries, status, cents) => {
    expect(seatAmountCents(entries, status)).toBe(cents);
  });
});

describe("seatHeldCents", () => {
  const hand = (sourceHeldCents: number | null): SeatSourceLine => ({
    sourceKind: "hand",
    checkoutId: null,
    orderId: null,
    sourceHeldCents,
  });
  const receipt = (from: typeof CHECKOUT | typeof ORDER, sourceHeldCents: number) => ({
    ...receiptColumns(from),
    sourceHeldCents,
  });

  it("adds the newest line of each source", () => {
    const newestFirst = [receipt(CHECKOUT, 2_000), hand(500), receipt(ORDER, 7_000)];
    expect(seatHeldCents([...newestFirst, receipt(CHECKOUT, 3_000), hand(900)])).toBe(9_500);
  });

  it("counts nothing from before a decision", () => {
    const decision = { ...hand(0), sourceKind: "decision" as const };
    expect(seatHeldCents([receipt(ORDER, 7_000), decision, receipt(CHECKOUT, 3_000)])).toBe(7_000);
  });

  it("counts an unstated hand amount, and an entry that names no source, as nothing", () => {
    const unnamed = { ...hand(null), sourceKind: null };
    expect(seatHeldCents([hand(null), unnamed, receipt(ORDER, 7_000)])).toBe(7_000);
  });
});

describe("totalCents", () => {
  it("adds up every source, and is 0 for a seat with none", () => {
    expect(
      totalCents(
        new Map([
          ["checkout-1", 3_000],
          ["hand", 2_000],
        ]),
      ),
    ).toBe(5_000);
    expect(totalCents(new Map())).toBe(0);
  });
});

describe("receiptId", () => {
  it("is the checkout's or the order's own", () => {
    expect(receiptId(CHECKOUT)).toBe("checkout-1");
    expect(receiptId(ORDER)).toBe("order-1");
    expect(sourceId(ORDER)).toBe("order-1");
    expect(sourceId("hand")).toBe("hand");
  });
});

describe("paidByDives", () => {
  type Entry = Parameters<typeof paidByDives>[0][number];
  const dives: Entry = {
    sourceKind: "dive_package",
    checkoutId: null,
    orderId: null,
    sourceHeldCents: 0,
    status: "paid",
  };
  const decision: Entry = { ...dives, sourceKind: "decision" };
  const gear: Entry = { ...receiptColumns(ORDER), sourceHeldCents: 3_000, status: "paid" };

  it.each([
    ["says yes when dives paid beside a gear invoice", [gear, dives], true],
    ["says yes when dives paid after a staff decision", [dives, decision], true],
    ["says no when a staff decision came after the dives", [gear, decision, dives], false],
    ["says no for money alone", [gear], false],
    ["says no for a seat with no history", [], false],
  ])("%s", (_why, newestFirst, answer) => {
    expect(paidByDives(newestFirst)).toBe(answer);
  });
});

describe("statusAfterFailedRefund", () => {
  type Entry = Parameters<typeof statusAfterFailedRefund>[0][number];
  const checkout = (status: Entry["status"], sourceHeldCents: number): Entry => ({
    status,
    sourceKind: "checkout",
    checkoutId: "checkout-1",
    orderId: null,
    sourceHeldCents,
  });
  const order = (status: Entry["status"], sourceHeldCents: number): Entry => ({
    status,
    sourceKind: "order",
    checkoutId: null,
    orderId: "order-1",
    sourceHeldCents,
  });
  const returnedByHand: Entry = {
    status: "refunded",
    sourceKind: "decision",
    checkoutId: null,
    orderId: null,
    sourceHeldCents: 0,
  };

  it.each<[string, Entry["status"], Entry[], number]>([
    [
      "goes back to the receipt's own once all of it returned",
      "deposit_paid",
      [checkout("refunded", 0), checkout("deposit_paid", 3_000)],
      3_000,
    ],
    [
      "stays partly refunded while some of it is still away",
      "partly_refunded",
      [checkout("refunded", 0), checkout("paid", 7_000)],
      5_000,
    ],
    [
      "stays partly refunded while another payment is still away",
      "partly_refunded",
      [
        checkout("refunded", 0),
        order("partly_refunded", 0),
        order("paid", 7_000),
        checkout("deposit_paid", 3_000),
      ],
      3_000,
    ],
    [
      "leaves a seat that was paid again as it is",
      "paid",
      [order("paid", 7_000), checkout("refunded", 0), checkout("deposit_paid", 3_000)],
      3_000,
    ],
    [
      "is partly refunded after everything was handed back by hand",
      "partly_refunded",
      [returnedByHand, checkout("partly_refunded", 5_000), checkout("paid", 7_000)],
      2_000,
    ],
    [
      "goes back to paid once all of it returned",
      "paid",
      [checkout("refunded", 0), checkout("paid", 7_000)],
      7_000,
    ],
    [
      "adds up to what the receipt still held",
      "paid",
      [checkout("partly_refunded", 4_000), checkout("paid", 7_000)],
      3_000,
    ],
    [
      "stays partly refunded one cent short",
      "partly_refunded",
      [checkout("partly_refunded", 4_000), checkout("paid", 7_000)],
      2_999,
    ],
    [
      "stays partly refunded while one cent of another payment is away",
      "partly_refunded",
      [
        checkout("refunded", 0),
        order("partly_refunded", 0),
        checkout("deposit_paid", 3_000),
        order("paid", 1),
      ],
      3_000,
    ],
    [
      "leaves a paid seat paid though another payment is away",
      "paid",
      [order("paid", 3_000), checkout("refunded", 0), checkout("deposit_paid", 7_000)],
      100,
    ],
    [
      "leaves a deposit a deposit though another payment is away",
      "deposit_paid",
      [order("deposit_paid", 3_000), checkout("refunded", 0), checkout("paid", 7_000)],
      100,
    ],
    [
      "asks only about payments since the last decision",
      "deposit_paid",
      [
        checkout("refunded", 0),
        checkout("deposit_paid", 3_000),
        returnedByHand,
        order("paid", 7_000),
      ],
      3_000,
    ],
    ["is partly refunded where nothing was ever paid", "partly_refunded", [], 500],
  ])("%s", (_why, status, newestFirst, tookBack) => {
    expect(statusAfterFailedRefund(newestFirst, { from: CHECKOUT, tookBack })).toBe(status);
  });
});

describe("handedBackBy", () => {
  const at = (minute: number) => new Date(Date.UTC(2031, 0, 1, 12, minute));
  const entry = (
    from: typeof CHECKOUT | "decision",
    amountCents: number | null,
    minute: number,
  ) => ({
    sourceKind: from === "decision" ? from : ("checkout" as const),
    checkoutId: from === "decision" ? null : from.checkoutId,
    orderId: null,
    sourceHeldCents: amountCents ?? 0,
    amountCents,
    occurredAt: at(minute),
  });
  const paid = entry(CHECKOUT, 7_000, 1);

  it.each([
    ["everything back by hand", [entry("decision", 0, 2), paid], true],
    ["everything back to the card", [entry(CHECKOUT, 0, 2), paid], true],
    [
      "a later mark that gave nothing back",
      [entry("decision", null, 3), entry("decision", 0, 2), paid],
      true,
    ],
    ["back in the moment of the reopening", [entry(CHECKOUT, 0, 5), paid], true],
    ["back a second time since", [entry("decision", 0, 7), entry(CHECKOUT, 0, 2), paid], true],
    ["back only since", [entry(CHECKOUT, 0, 6), paid], false],
    ["only part of it back", [entry(CHECKOUT, 1, 2), paid], false],
    ["paid again after it went back", [entry(CHECKOUT, 7_000, 3), entry("decision", 0, 2)], false],
    ["a mark that gave nothing back", [entry("decision", null, 2), paid], false],
    ["no entry at all", [], false],
  ])("%s", (_why, newestFirst, handedBack) => {
    expect(handedBackBy(newestFirst, CHECKOUT, at(5))).toBe(handedBack);
  });

  it("knows an invoice from a checkout", () => {
    const invoice = {
      ...paid,
      sourceKind: "order" as const,
      checkoutId: null,
      orderId: ORDER.orderId,
    };
    const packagePaidFirst = { ...entry("decision", 0, 0), sourceKind: "dive_package" as const };
    expect(handedBackBy([invoice, packagePaidFirst], ORDER, at(5))).toBe(false);
  });
});

describe("handTakings", () => {
  const day = (date: number) => new Date(Date.UTC(2031, 5, date));
  const entry = (
    sourceKind: SeatSourceLine["sourceKind"],
    sourceHeldCents: number | null,
    date: number,
  ) => ({ checkoutId: null, orderId: null, sourceKind, sourceHeldCents, occurredAt: day(date) });
  const taken = (cents: number, date: number) => ({ cents, takenAt: day(date) });

  it.each([
    ["nothing on a seat with no entries", [], []],
    ["one mark at its own time", [entry("hand", 3_000, 1)], [taken(3_000, 1)]],
    [
      "each part when it was taken",
      [entry("hand", 3_000, 1), entry("hand", 12_000, 2)],
      [taken(3_000, 1), taken(9_000, 2)],
    ],
    [
      "nothing new for a mark that takes no money",
      [entry("hand", 3_000, 1), entry("hand", 3_000, 2)],
      [taken(3_000, 1)],
    ],
    [
      "a card payment between two marks as no hand money",
      [entry("hand", 3_000, 1), entry("checkout", 5_000, 2), entry("hand", 4_000, 3)],
      [taken(3_000, 1), taken(1_000, 3)],
    ],
    [
      "part given back, off the newest money first",
      [entry("hand", 3_000, 1), entry("hand", 12_000, 2), entry("hand", 5_000, 3)],
      [taken(3_000, 1), taken(2_000, 2)],
    ],
    [
      "more given back than the newest money, off the older too",
      [entry("hand", 3_000, 1), entry("hand", 12_000, 2), entry("hand", 1_000, 3)],
      [taken(1_000, 1)],
    ],
    [
      "exactly the newest money given back",
      [entry("hand", 3_000, 1), entry("hand", 12_000, 2), entry("hand", 3_000, 3)],
      [taken(3_000, 1)],
    ],
    [
      "the last cent left after money was given back",
      [entry("hand", 3_000, 1), entry("hand", 1, 2)],
      [taken(1, 1)],
    ],
    [
      "only what came after the seat was cleared",
      [entry("hand", 3_000, 1), entry("decision", 0, 2), entry("hand", 2_000, 3)],
      [taken(2_000, 3)],
    ],
    ["nothing for an amount nobody recorded", [entry("hand", null, 1)], []],
  ])("counts %s", (_what, oldestFirst, takings) => {
    expect(handTakings(oldestFirst.toReversed())).toEqual(takings);
  });
});

describe("returnedCents", () => {
  type Entry = Parameters<typeof returnedCents>[0][number];
  const checkout = (id: string, sourceHeldCents: number, says: Partial<Entry>): Entry => ({
    status: "paid",
    operation: "checkout_settled",
    sourceKind: "checkout",
    checkoutId: id,
    orderId: null,
    sourceHeldCents,
    ...says,
  });
  const decided = (status: Entry["status"]): Entry => ({
    status,
    operation: "manual_mark",
    sourceKind: "decision",
    checkoutId: null,
    orderId: null,
    sourceHeldCents: 0,
  });
  const cash = (status: Entry["status"], sourceHeldCents: number): Entry => ({
    ...decided(status),
    sourceKind: "hand",
    sourceHeldCents,
  });
  const refund = { operation: "cancellation_refund" } as const;
  const deposit = checkout("deposit", 3_000, { status: "deposit_paid" });
  const balance = checkout("balance", 7_000, {});
  const depositBack = checkout("deposit", 0, { ...refund, status: "partly_refunded" });
  const balanceBack = checkout("balance", 0, { ...refund, status: "refunded" });

  it.each<[string, Entry[], number]>([
    ["counts nothing on a seat only paid", [deposit, balance], 0],
    ["compares each payment with itself", [deposit, balance, depositBack], 3_000],
    ["adds up every payment given back", [deposit, balance, depositBack, balanceBack], 10_000],
    [
      "uncounts a refund that failed",
      [
        deposit,
        balance,
        depositBack,
        balanceBack,
        checkout("deposit", 3_000, { operation: "refund_failed", status: "partly_refunded" }),
      ],
      7_000,
    ],
    ...(
      [
        "order_refunded",
        "cancellation_refund",
        "shop_cancellation_refund",
        "stripe_dashboard_refund",
      ] as const
    ).map((operation): [string, Entry[], number] => [
      `counts ${operation} on a seat its package keeps paid`,
      [balance, checkout("balance", 0, { operation })],
      7_000,
    ]),
    [
      "counts the part of the cash staff hand back",
      [cash("paid", 5_000), cash("partly_refunded", 2_000)],
      3_000,
    ],
    [
      "counts all the seat held when staff hand it back",
      [deposit, balance, decided("refunded")],
      10_000,
    ],
    ["counts nothing when staff clear the seat", [deposit, balance, decided("waived")], 0],
    [
      "counts nothing for a new payment on a partly refunded seat",
      [deposit, depositBack, checkout("balance", 7_000, { status: "partly_refunded" })],
      3_000,
    ],
    [
      "counts nothing for a correction that is no refund",
      [balance, checkout("balance", 6_000, {})],
      0,
    ],
  ])("%s", (_why, oldestFirst, cents) => {
    expect(returnedCents(oldestFirst.toReversed())).toBe(cents);
  });
});
