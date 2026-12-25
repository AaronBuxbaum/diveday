import { describe, expect, it } from "vitest";
import {
  handedBackAt,
  lineWithoutReceipt,
  namesReceipt,
  receiptColumns,
  receiptHeldCents,
  receiptId,
  type SeatSourceLine,
  seatHeldCents,
  statusAfterFailedRefund,
  totalCents,
} from "./seat-source";

const CHECKOUT = { checkoutId: "checkout-1" };
const ORDER = { orderId: "order-1" };
const seat = (status: string, amountCents: number | null, manualHeldCents = amountCents ?? 0) => ({
  status,
  amountCents,
  manualHeldCents,
});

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
    expect(namesReceipt({ from: "hand" })).toBe(false);
  });
});

describe("lineWithoutReceipt", () => {
  const none = { checkoutId: null, orderId: null };

  it.each([
    ["cash that settles the seat", seat("paid", 9_000), 9_000],
    ["cash beside a card payment", seat("paid", 9_000, 2_000), 2_000],
    ["cash all handed back", seat("refunded", 0), 0],
    ["a deposit of a stated amount", seat("deposit_paid", 2_000), 2_000],
    ["a deposit nobody stated the amount of", seat("deposit_paid", null), null],
  ])("holds by hand: %s", (_why, after, sourceHeldCents) => {
    expect(lineWithoutReceipt("hand", after)).toEqual({
      ...none,
      sourceKind: "hand",
      sourceHeldCents,
    });
  });

  it.each([
    ["unpaid", seat("unpaid", null)],
    ["waived", seat("waived", null)],
    ["paid with no amount", seat("paid", null)],
  ])("starts the seat's sources again when a hand marks it %s", (_why, after) => {
    expect(lineWithoutReceipt("hand", after)).toEqual({
      ...none,
      sourceKind: "decision",
      sourceHeldCents: 0,
    });
  });

  it.each(["dive_package", "trip_credit", "decision"] as const)(
    "holds no money from %s",
    (from) => {
      expect(lineWithoutReceipt(from, seat("paid", 9_000))).toEqual({
        ...none,
        sourceKind: from,
        sourceHeldCents: 0,
      });
    },
  );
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

describe("handedBackAt", () => {
  const at = (minute: number) => new Date(Date.UTC(2031, 0, 1, 12, minute));
  const paid = (minute: number) => ({
    status: "paid" as const,
    sourceKind: "checkout" as const,
    checkoutId: "checkout-1",
    orderId: null,
    sourceHeldCents: 7_000,
    occurredAt: at(minute),
  });
  const decided = (status: "refunded" | "unpaid", minute: number) => ({
    status,
    sourceKind: "decision" as const,
    checkoutId: null,
    orderId: null,
    sourceHeldCents: 0,
    occurredAt: at(minute),
  });

  it("names the newest return by hand after the payment", () => {
    expect(handedBackAt([decided("unpaid", 3), decided("refunded", 2), paid(1)], CHECKOUT)).toEqual(
      at(2),
    );
  });

  it("is nothing for a payment written since, or a seat nobody handed anything back on", () => {
    expect(handedBackAt([paid(3), decided("refunded", 2)], CHECKOUT)).toBeNull();
    expect(handedBackAt([decided("unpaid", 2), paid(1)], CHECKOUT)).toBeNull();
    expect(handedBackAt([decided("unpaid", 2)], ORDER)).toBeNull();
  });
});
