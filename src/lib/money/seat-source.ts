import type { PaymentEventOperation } from "@/db/schema";
import type { PaymentStatusValue } from "@/lib/money/payment-source";
import { centsOrZero } from "./cents";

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

type HandChange = { from: "hand"; holds: number | null };

export type ReceiptChange =
  | { from: ReceiptSource; holds: number }
  | { from: ReceiptSource; gaveBack: number }
  | { from: ReceiptSource; tookBack: number };

export type SeatSourceChange =
  | ReceiptChange
  | HandChange
  | { from: Exclude<NoReceiptKind, "hand"> };

export type SeatSourceLine = {
  sourceKind: SeatSourceKind;
  checkoutId: string | null;
  orderId: string | null;
  sourceHeldCents: number | null;
};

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

const WITHOUT_RECEIPT = { checkoutId: null, orderId: null };

export function sourceLine(
  change: SeatSourceChange,
  status: PaymentStatusValue,
  heldCents: number,
): SeatSourceLine {
  if (namesReceipt(change))
    return { ...receiptColumns(change.from), sourceHeldCents: receiptHeldCents(change, heldCents) };
  if (change.from !== "hand")
    return { ...WITHOUT_RECEIPT, sourceKind: change.from, sourceHeldCents: 0 };
  const clearsTheSeat =
    status === "unpaid" || status === "waived" || (status === "paid" && change.holds === null);
  if (clearsTheSeat) return { ...WITHOUT_RECEIPT, sourceKind: "decision", sourceHeldCents: 0 };
  const sourceHeldCents = status === "deposit_paid" ? change.holds : centsOrZero(change.holds);
  return { ...WITHOUT_RECEIPT, sourceKind: "hand", sourceHeldCents };
}

export function seatAmountCents(
  newestFirst: readonly [SeatSourceEntry, ...SeatSourceEntry[]],
  status: PaymentStatusValue,
): number | null {
  if (status === "refunded") return 0;
  const [newest] = newestFirst;
  const nothingToAdd = newest.sourceKind === "decision" || newest.sourceHeldCents === null;
  return nothingToAdd || status === "unpaid" ? null : seatHeldCents(newestFirst);
}

export type SeatSourceEntry = Omit<SeatSourceLine, "sourceKind"> & {
  sourceKind: SeatSourceKind | null;
};

export function heldBySeatSource(newestFirst: readonly SeatSourceEntry[]): Map<string, number> {
  const held = new Map<string, number>();
  for (const { sourceKind, checkoutId, orderId, sourceHeldCents } of newestFirst) {
    if (sourceKind === "decision") break;
    const source = checkoutId ?? orderId ?? sourceKind ?? "unnamed";
    if (!held.has(source)) held.set(source, centsOrZero(sourceHeldCents));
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

export function sourceId(from: SeatSourceChange["from"]): string {
  return typeof from === "string" ? from : receiptId(from);
}

export function handedBackBy(
  newestFirst: readonly (SeatSourceEntry & { amountCents: number | null; occurredAt: Date })[],
  from: ReceiptSource,
  rebookedAt: Date,
): boolean {
  const source = receiptId(from);
  for (const { checkoutId, orderId, amountCents, occurredAt } of newestFirst) {
    if (amountCents === 0 && occurredAt <= rebookedAt) return true;
    if (checkoutId === source || orderId === source) return false;
  }
  return false;
}

type HandTaking = { cents: number; takenAt: Date };

function keepOldest(takings: readonly HandTaking[], cents: number): HandTaking[] {
  let left = cents;
  return takings.flatMap((taking) => {
    const kept = Math.min(left, taking.cents);
    left -= kept;
    return kept > 0 ? [{ ...taking, cents: kept }] : [];
  });
}

export function handTakings(
  newestFirst: readonly (SeatSourceEntry & { occurredAt: Date })[],
): HandTaking[] {
  let takings: HandTaking[] = [];
  let taken = 0;
  for (const { sourceKind, sourceHeldCents, occurredAt } of newestFirst.toReversed()) {
    if (sourceKind !== "hand" && sourceKind !== "decision") continue;
    const held = centsOrZero(sourceHeldCents);
    if (held > taken) takings.push({ cents: held - taken, takenAt: occurredAt });
    else takings = keepOldest(takings, held);
    taken = held;
  }
  return takings;
}

type SeatEntry = SeatSourceEntry & { status: PaymentStatusValue };

const SENDS_BACK: ReadonlySet<PaymentEventOperation> = new Set<PaymentEventOperation>([
  "order_refunded",
  "cancellation_refund",
  "shop_cancellation_refund",
  "stripe_dashboard_refund",
]);

export function returnedCents(
  newestFirst: readonly (SeatEntry & { operation: PaymentEventOperation })[],
): number {
  let returned = 0;
  for (const [at, { status, operation }] of newestFirst.entries()) {
    const gaveBack =
      seatHeldCents(newestFirst.slice(at + 1)) - seatHeldCents(newestFirst.slice(at));
    if (operation === "refund_failed") returned += gaveBack;
    else if (status === "refunded" || status === "partly_refunded" || SENDS_BACK.has(operation))
      returned += Math.max(0, gaveBack);
  }
  return returned;
}

function sinceLastDecision(newestFirst: readonly SeatEntry[]): SeatEntry[] {
  const since: SeatEntry[] = [];
  for (const entry of newestFirst) {
    if (entry.sourceKind === "decision") break;
    since.push(entry);
  }
  return since;
}

export function paidByDives(newestFirst: readonly SeatEntry[]): boolean {
  return sinceLastDecision(newestFirst).some(({ sourceKind }) => sourceKind === "dive_package");
}

function heldFrom(held: ReadonlyMap<string, number>, source: string): number {
  return totalCents(new Map([...held].filter(([each]) => each === source)));
}

export function statusAfterFailedRefund(
  newestFirst: readonly SeatEntry[],
  back: { from: ReceiptSource; tookBack: number },
): PaymentStatusValue {
  const [current] = newestFirst;
  if (current?.status === "paid" || current?.status === "deposit_paid") return current.status;
  const held = heldBySeatSource(newestFirst);
  const returnedTo = receiptId(back.from);
  held.set(returnedTo, heldFrom(held, returnedTo) + back.tookBack);
  const since = sinceLastDecision(newestFirst);
  for (const entry of since)
    for (const [source, onceHeldCents] of heldBySeatSource([entry]))
      if (onceHeldCents > heldFrom(held, source)) return "partly_refunded";
  const receipt = since.find(({ status }) => status === "paid" || status === "deposit_paid");
  return receipt ? receipt.status : "partly_refunded";
}
