import type { OrderCollection } from "@/db/schema";
import { readTypedMoney } from "@/lib/people/forgiving-fields";
import { isOneOf } from "@/lib/platform/is-one-of";
import { uuidParam } from "@/lib/platform/uuid";
import { centsOrZero } from "./cents";
import { majorToMinor } from "./money";

/**
 * **The roster's Paid mark** (a hand-marked payment records its money). A
 * staffer marking a seat paid or deposit-paid
 * says how much changed hands and how — cash, card on the shop's own
 * terminal, or anything else — so counter money reaches Reports instead of
 * a `paid` row with no amount, which every revenue sum read as $0.
 *
 * The split of who may do what follows the action's existing rule
 * (`markPaymentAction`): recording money is crew work, deciding
 * about money is not. A Paid mark **with no money** is a free seat by another
 * name, so it takes the same write-off right a waiver does.
 */
export const MANUAL_PAYMENT_METHODS = ["cash", "card", "other"] as const;
export type ManualPaymentMethodCode = (typeof MANUAL_PAYMENT_METHODS)[number];

export const HAND_MARK_STATUSES = ["unpaid", "deposit_paid", "paid", "waived", "refunded"] as const;
export type HandMarkStatus = (typeof HAND_MARK_STATUSES)[number];

export function isHandMarkStatus(status: string): status is HandMarkStatus {
  return isOneOf(HAND_MARK_STATUSES, status);
}

/** The statuses a hand mark can attach money to. */
const MONEY_STATUSES = new Set(["paid", "deposit_paid"]);

export type ManualPaymentMarkReading =
  /** Money changed hands: this much, this way. */
  | { kind: "money"; amountCents: number; method: ManualPaymentMethodCode }
  /** Paid or deposit-paid with no amount (blank or zero): a write-off. */
  | { kind: "no_money" }
  /** A status that carries no money of its own (unpaid, waived, refunded). */
  | { kind: "not_money" }
  /** Something was typed that cannot be read; never guessed at. */
  | { kind: "invalid"; field: "amount" | "method" };

function isManualPaymentMethod(value: unknown): value is ManualPaymentMethodCode {
  return isOneOf(MANUAL_PAYMENT_METHODS, value);
}

/**
 * Read one submission of the Paid mark. `amountRaw` is what the staffer typed,
 * in the shop's currency's major unit ("120", "$54.50", "62,50");
 * `methodRaw` is the method control's value.
 */
export function readManualPaymentMark(
  status: string,
  amountRaw: string | null,
  methodRaw: string | null,
  currency: string,
): ManualPaymentMarkReading {
  if (!MONEY_STATUSES.has(status)) return { kind: "not_money" };
  const typed = (amountRaw ?? "").trim();
  if (!typed) return { kind: "no_money" };
  const reading = readTypedMoney(typed, currency);
  if (!reading) return { kind: "invalid", field: "amount" };
  const amountCents = majorToMinor(Number(reading.canonical), currency);
  if (amountCents === 0) return { kind: "no_money" };
  if (!isManualPaymentMethod(methodRaw)) return { kind: "invalid", field: "method" };
  return { kind: "money", amountCents, method: methodRaw };
}

/** An external refund records money already returned, never more than held. */
export function readExternalRefundAmount(
  raw: FormDataEntryValue | null,
  heldCents: number,
  currency: string,
): number | null {
  if (raw === null) return heldCents > 0 ? heldCents : null;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const reading = readTypedMoney(raw, currency);
  if (!reading) return null;
  const amountCents = majorToMinor(Number(reading.canonical), currency);
  return Number.isSafeInteger(amountCents) && amountCents > 0 && amountCents <= heldCents
    ? amountCents
    : null;
}

/**
 * **What a bounced Paid mark carries back, and nothing else**. A
 * Paid mark the server refuses redirects to the roster with a notice; without
 * this the sheet reopened empty and a staffer at the dock retyped the amount
 * and picked the method again after every error, with a line waiting.
 *
 * Three plain values ride the URL: which money status was picked, the amount in
 * the currency's smallest unit as digits, and the method's code. Nothing else
 * from the form does (no notes, no names), and none is echoed as typed: the
 * amount is the parsed figure, the status and method are matched against their
 * own lists, so an unreadable value is dropped, never repeated.
 */
const MARK_RETRY_PARAMS = {
  status: "markStatus",
  amount: "markAmount",
  method: "markMethod",
} as const;

/** The largest amount the sheet will be pre-filled with: $1,000,000.00 in cents. */
const MARK_RETRY_MAX_CENTS = 100_000_000;

/**
 * One submission of the Paid mark's form, read once: the mark itself, and what
 * a refusal of it carries back.
 */
export function readPaymentMarkForm(formData: FormData, status: string, currency: string) {
  const amountRaw = formData.get("amount") === null ? null : String(formData.get("amount"));
  const methodRaw = formData.get("method") === null ? null : String(formData.get("method"));
  return {
    mark: readManualPaymentMark(status, amountRaw, methodRaw, currency),
    retry: markRetryParams(status, amountRaw, methodRaw, currency),
  };
}

export type MarkRetry = {
  status: "paid" | "deposit_paid";
  amountCents: number | null;
  method: ManualPaymentMethodCode | null;
};

/**
 * The query values for `noticeUrl` when the Paid mark bounces: what the staffer
 * picked and typed, as far as it can be read. Empty for a status that carries
 * no money, so an unrelated refusal adds nothing to the URL.
 */
export function markRetryParams(
  status: string,
  amountRaw: string | null,
  methodRaw: string | null,
  currency: string,
): Record<string, string | undefined> {
  if (!MONEY_STATUSES.has(status)) return {};
  const typed = (amountRaw ?? "").trim();
  const reading = typed ? readTypedMoney(typed, currency) : null;
  const cents = reading ? majorToMinor(Number(reading.canonical), currency) : 0;
  return {
    [MARK_RETRY_PARAMS.status]: status,
    [MARK_RETRY_PARAMS.amount]:
      cents > 0 && cents <= MARK_RETRY_MAX_CENTS ? String(cents) : undefined,
    [MARK_RETRY_PARAMS.method]: isManualPaymentMethod(methodRaw) ? methodRaw : undefined,
  };
}

/**
 * Read a bounced Paid mark back off the page's query string. The params are
 * hand-editable, so each is validated on its own: an unknown status means no
 * retry at all, and an oversized, negative, fractional or non-numeric amount,
 * or an unknown method, falls back to empty rather than failing the page.
 */
export function readMarkRetry(raw: {
  status?: string;
  amount?: string;
  method?: string;
}): MarkRetry | null {
  if (raw.status !== "paid" && raw.status !== "deposit_paid") return null;
  const amountCents =
    raw.amount !== undefined && /^[1-9]\d{0,8}$/.test(raw.amount) ? Number(raw.amount) : null;
  return {
    status: raw.status,
    amountCents: amountCents !== null && amountCents <= MARK_RETRY_MAX_CENTS ? amountCents : null,
    method: isManualPaymentMethod(raw.method) ? raw.method : null,
  };
}

/**
 * Whether this mark is a decision about money — the right `can(…, "refund")` gates.
 *
 * Two marks are: Paid or Deposit paid with no money at all, and Paid on less
 * than the seat owes (`balanceOwedCents`, before the mark), which writes the
 * rest off however small the amount typed — a cent is not a payment for a
 * $120 seat. Crew may still record part of the fare as Deposit paid, which
 * settles nothing.
 */
export function markNeedsWriteOffRight(
  reading: ManualPaymentMarkReading,
  status: string,
  balanceOwedCents: number | null,
): boolean {
  if (reading.kind === "no_money") return true;
  return (
    reading.kind === "money" &&
    status === "paid" &&
    balanceOwedCents !== null &&
    reading.amountCents < balanceOwedCents
  );
}

/** A party seat as the party mark sees it: what it owes, and whether a hand mark may touch it. */
export type PartySeatOwing = {
  bookingId: string;
  /** What the seat still owes, or null when it owes nothing or names no price. */
  owedCents: number | null;
  /** The seat was paid through DiveDay (Stripe or a package): a hand mark would lose the payment's pointer. */
  handMarkRefused: boolean;
};

export type PartyShare = {
  bookingId: string;
  amountCents: number;
  /** The share clears the seat's balance. Otherwise it is a deposit on a seat the money ran out on. */
  settles: boolean;
};

export type PartySplit =
  /** `unspentCents` is what the party still owes after this payment. */
  | { kind: "split"; shares: PartyShare[]; unspentCents: number }
  | { kind: "over"; owedCents: number }
  | { kind: "nothing_owed" }
  | { kind: "refused"; bookingId: string };

/**
 * **Split one payment across a party**. Each seat in turn takes
 * its balance owed, never more, so a seat is never overpaid and never written
 * off: when the money runs out the seat it runs out on takes the rest as a
 * deposit, and the seats after it are left alone and still owe. A payment
 * larger than the whole party owes is refused rather than spread, since the
 * extra has no seat to land on.
 *
 * The seats arrive in the order the money should be applied (the lead's own
 * first). A seat paid through DiveDay that still owes refuses the whole mark:
 * the single-seat mark refuses it for the same reason, and applying the rest
 * of the party around it would leave the staffer unsure what was taken.
 */
export function splitPartyPayment(
  amountCents: number,
  seats: readonly PartySeatOwing[],
): PartySplit {
  const owing = seats.filter((seat) => seat.owedCents !== null && seat.owedCents > 0);
  const refused = owing.find((seat) => seat.handMarkRefused);
  if (refused) return { kind: "refused", bookingId: refused.bookingId };
  const owedCents = owing.reduce((sum, seat) => sum + (seat.owedCents ?? 0), 0);
  if (owedCents === 0) return { kind: "nothing_owed" };
  if (amountCents > owedCents) return { kind: "over", owedCents };
  const shares: PartyShare[] = [];
  let remaining = amountCents;
  for (const seat of owing) {
    if (remaining <= 0) break;
    const owed = seat.owedCents ?? 0;
    const share = Math.min(owed, remaining);
    shares.push({ bookingId: seat.bookingId, amountCents: share, settles: share === owed });
    remaining -= share;
  }
  return { kind: "split", shares, unspentCents: owedCents - amountCents };
}

export type PartyAsk = {
  leadBookingId: string;
  amountCents: number;
  method: ManualPaymentMethodCode;
};

/**
 * Read a party payment waiting to be confirmed back off the page's query
 * string. Hand-editable, so each value is validated on its own;
 * anything unreadable means there is nothing to confirm.
 */
export function readPartyAsk(raw: {
  lead: string | undefined;
  amount: string | undefined;
  method: string | undefined;
}): PartyAsk | null {
  const leadBookingId = uuidParam(raw.lead);
  if (!leadBookingId) return null;
  if (raw.amount === undefined || !/^[1-9]\d{0,8}$/.test(raw.amount)) return null;
  const amountCents = Number(raw.amount);
  if (amountCents > MARK_RETRY_MAX_CENTS || !isManualPaymentMethod(raw.method)) return null;
  return { leadBookingId, amountCents, method: raw.method };
}

export function owedBeforeHandMark(
  status: string | null | undefined,
  facts: { balanceOwedCents: number | null; seatPriceCents: number | null } | null | undefined,
): number | null {
  return status === "refunded"
    ? (facts?.seatPriceCents ?? null)
    : (facts?.balanceOwedCents ?? null);
}

const COUNTER_INVOICE_PROVIDERS: ReadonlySet<string | null> = new Set<
  Exclude<OrderCollection, "stripe_invoice" | "local_invoice">
>(["cash", "card_machine", "bank_transfer", "other", "room_charge"]);

type SeatBeforeMark = {
  status: string;
  amountCents: number | null;
  handHeldCents: number;
  alsoByHand: boolean;
  provider: string | null;
  method: ManualPaymentMethodCode | null;
  paidOnlyExtras?: boolean;
};

/** Whether a new manual receipt must add to money already held. */
export function addsToHeldMoney(previous: Omit<SeatBeforeMark, "method">): boolean {
  if (previous.paidOnlyExtras) return true;
  if (previous.status === "deposit_paid")
    return (
      previous.provider === null ||
      previous.provider === "stripe" ||
      COUNTER_INVOICE_PROVIDERS.has(previous.provider)
    );
  if (previous.status !== "partly_refunded") return false;
  return previous.provider === null || onlyHandMoneyLeft(previous);
}

function onlyHandMoneyLeft(seat: Omit<SeatBeforeMark, "method">): boolean {
  return seat.alsoByHand && seat.amountCents === seat.handHeldCents;
}

export function handMoneyAfterMark(
  previous: SeatBeforeMark | null,
  reading: ManualPaymentMarkReading,
): { holds: number | null; method: ManualPaymentMethodCode | null } {
  const kept = previous && addsToHeldMoney(previous) ? previous : null;
  if (reading.kind === "money")
    return {
      holds: centsOrZero(kept?.handHeldCents) + reading.amountCents,
      method: reading.method,
    };
  if (reading.kind === "no_money" && kept)
    return { holds: kept.handHeldCents, method: kept.method };
  return { holds: null, method: null };
}

export function handMarkOverPriceCents(
  typedMajor: string,
  owedCents: number | null,
  currency: string,
): number | null {
  const major = Number(typedMajor.trim());
  if (owedCents === null || typedMajor.trim() === "" || !Number.isFinite(major)) return null;
  const overCents = majorToMinor(major, currency) - owedCents;
  return overCents > 0 ? overCents : null;
}
