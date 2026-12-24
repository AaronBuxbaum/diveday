import type { PaymentStatusValue } from "@/lib/money/payment-source";

export const SEAT_SOURCE_KINDS = [
  "checkout",
  "order",
  "hand",
  "dive_package",
  "trip_credit",
  "decision",
] as const;

export type SeatSourceKind = (typeof SEAT_SOURCE_KINDS)[number];

export type ReceiptSource = { checkoutId: string } | { orderId: string };

type NoReceiptKind = Exclude<SeatSourceKind, "checkout" | "order">;

export type ReceiptChange =
  | { from: ReceiptSource; holds: number }
  | { from: ReceiptSource; gaveBack: number }
  | { from: ReceiptSource; tookBack: number };

export type SeatSourceChange = ReceiptChange | { from: NoReceiptKind };

export type SeatSourceLine = {
  sourceKind: SeatSourceKind;
  checkoutId: string | null;
  orderId: string | null;
  sourceHeldCents: number | null;
};

type SeatAfter = { status: string; amountCents: number | null; manualHeldCents: number };

export function namesReceipt(change: SeatSourceChange): change is ReceiptChange {
  return typeof change.from !== "string";
}

export function receiptColumns(from: ReceiptSource) {
  return "checkoutId" in from
    ? { sourceKind: "checkout" as const, checkoutId: from.checkoutId, orderId: null }
    : { sourceKind: "order" as const, checkoutId: null, orderId: from.orderId };
}

export function receiptHeldCents(change: ReceiptChange, heldCents: number): number {
  if ("holds" in change) return change.holds;
  if ("gaveBack" in change) return Math.max(0, heldCents - change.gaveBack);
  return heldCents + change.tookBack;
}

function handLeavesNothing(seat: SeatAfter): boolean {
  if (seat.status === "unpaid" || seat.status === "waived") return true;
  return seat.status === "paid" && seat.amountCents === null;
}

export function lineWithoutReceipt(from: NoReceiptKind, seat: SeatAfter): SeatSourceLine {
  const noReceipt = { checkoutId: null, orderId: null };
  if (from !== "hand") return { ...noReceipt, sourceKind: from, sourceHeldCents: 0 };
  if (handLeavesNothing(seat)) return { ...noReceipt, sourceKind: "decision", sourceHeldCents: 0 };
  const sourceHeldCents =
    seat.status === "deposit_paid" && seat.amountCents === null ? null : seat.manualHeldCents;
  return { ...noReceipt, sourceKind: "hand", sourceHeldCents };
}

export type SeatSourceEntry = Omit<SeatSourceLine, "sourceKind"> & {
  sourceKind: SeatSourceKind | null;
};

export function heldBySeatSource(newestFirst: readonly SeatSourceEntry[]): Map<string, number> {
  const held = new Map<string, number>();
  for (const { sourceKind, checkoutId, orderId, sourceHeldCents } of newestFirst) {
    if (sourceKind === "decision") break;
    const source = checkoutId ?? orderId ?? sourceKind ?? "unnamed";
    if (!held.has(source)) held.set(source, sourceHeldCents ?? 0); // mutation-ok: a held 0 and an unstated amount both count as 0
  }
  return held;
}

export function seatHeldCents(newestFirst: readonly SeatSourceEntry[]): number {
  return totalCents(heldBySeatSource(newestFirst));
}

export function totalCents(held: ReadonlyMap<string, number>): number {
  let cents = 0;
  for (const each of held.values()) cents += each;
  return cents;
}

export function receiptId(from: ReceiptSource): string {
  return "checkoutId" in from ? from.checkoutId : from.orderId;
}

export function handedBackAt(
  newestFirst: readonly (SeatSourceEntry & { status: PaymentStatusValue; occurredAt: Date })[],
  from: ReceiptSource,
): Date | null {
  const source = receiptId(from);
  for (const { checkoutId, orderId, sourceKind, status, occurredAt } of newestFirst) {
    if ((checkoutId ?? orderId) === source) return null;
    if (sourceKind === "decision" && status === "refunded") return occurredAt;
  }
  return null;
}

type SeatEntry = SeatSourceEntry & { status: PaymentStatusValue };

export function statusAfterFailedRefund(
  newestFirst: readonly SeatEntry[],
  back: { from: ReceiptSource; tookBack: number },
): PaymentStatusValue {
  const [current] = newestFirst;
  if (current?.status === "paid" || current?.status === "deposit_paid") return current.status;
  const decidedAt = newestFirst.findIndex((entry) => entry.sourceKind === "decision");
  const sinceDecision = decidedAt === -1 ? newestFirst : newestFirst.slice(0, decidedAt);
  const held = heldBySeatSource(newestFirst);
  const returnedTo = receiptId(back.from);
  held.set(returnedTo, (held.get(returnedTo) ?? 0) + back.tookBack);
  const somethingStillReturned = sinceDecision.some(
    ({ checkoutId, orderId, sourceHeldCents }) =>
      (sourceHeldCents ?? 0) > (held.get(checkoutId ?? orderId ?? "hand") ?? 0),
  );
  const receipt = sinceDecision.find(
    ({ status }) => status === "paid" || status === "deposit_paid",
  );
  return receipt && !somethingStillReturned ? receipt.status : "partly_refunded";
}
