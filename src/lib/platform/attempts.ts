/**
 * The attempt grammar for every ledger of work DiveDay still owes: `pending`, `in_flight`, then
 * `done` or `failed`. Each ledger keeps its own status word, placed by {@link LEDGER_STATES};
 * `src/db/platform/unfinished.ts` is the one reader. Two derived kinds have no status column.
 */

import type {
  MediaDeletionAttempt,
  PaymentOperationIntent,
  ProcessorErasureObligation,
} from "@/db/schema";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import { DAY_MS, MINUTE_MS } from "@/lib/time/clock";

export type AttemptState = "pending" | "in_flight" | "done" | "failed";

export const UNFINISHED_KINDS = [
  "payment_operation",
  "media_deletion",
  "processor_erasure",
  "shop_cancellation_refund",
  "owed_cancellation_refund",
  "failed_refund",
] as const;

export type UnfinishedKind = (typeof UNFINISHED_KINDS)[number];

export type AttemptRule = {
  /** How long a call may be out before the row is stuck; zero means unfinished from creation. */
  stuckAfterMs: number;
  /** How long before Today raises it: never sooner than the kind's own queue. */
  todayAfterMs: number;
  unfinished: readonly AttemptState[];
};

/** Longer than any Stripe round trip; also the horizon of every claim taken for such a call. */
const PAYMENT_WINDOW_MS = 5 * MINUTE_MS;

export const ATTEMPT_RULES = {
  /** A Stripe side effect still `started` past the window; a `failed` intent is Stripe's answer. */
  payment_operation: {
    stuckAfterMs: PAYMENT_WINDOW_MS,
    todayAfterMs: PAYMENT_WINDOW_MS,
    unfinished: ["in_flight"],
  },
  /**
   * An erasure queues its deletes inside its transaction for the daily retry, so never skip a
   * `pending` row as "already in flight", or those deletes starve.
   */
  media_deletion: {
    stuckAfterMs: PAYMENT_WINDOW_MS,
    todayAfterMs: PAYMENT_WINDOW_MS,
    unfinished: ["in_flight", "failed"],
  },
  /** Owed from the scrub's commit; a failed delete stays owed (ADR 20260803-processor-erasure-obligations). */
  processor_erasure: { stuckAfterMs: 0, todayAfterMs: 0, unfinished: ["pending"] },
  /** Today's day is measured from `trips.cancelled_at`, when the money became owed, not from payment. */
  shop_cancellation_refund: { stuckAfterMs: 0, todayAfterMs: DAY_MS, unfinished: ["pending"] },
  owed_cancellation_refund: { stuckAfterMs: 0, todayAfterMs: 0, unfinished: ["pending"] },
  failed_refund: { stuckAfterMs: 0, todayAfterMs: 0, unfinished: ["failed"] },
} as const satisfies Record<UnfinishedKind, AttemptRule>;

/** Each ledger's status word, placed; a media deletion's `pending` is `in_flight`. */
export const LEDGER_STATES = {
  payment_operation: {
    started: "in_flight",
    succeeded: "done",
    failed: "failed",
  } satisfies Record<PaymentOperationIntent["status"], AttemptState>,
  media_deletion: {
    pending: "in_flight",
    succeeded: "done",
    failed: "failed",
  } satisfies Record<MediaDeletionAttempt["status"], AttemptState>,
  processor_erasure: {
    owed: "pending",
    discharged: "done",
  } satisfies Record<ProcessorErasureObligation["status"], AttemptState>,
} as const;

/** The derived kinds, which have no status column and read as one fixed state. */
export const DERIVED_STATES = {
  shop_cancellation_refund: "pending",
  owed_cancellation_refund: "pending",
  failed_refund: "failed",
} as const satisfies Record<Exclude<UnfinishedKind, keyof typeof LEDGER_STATES>, AttemptState>;

export type LedgerKind = keyof typeof LEDGER_STATES;
export type LedgerStatus<K extends LedgerKind> = keyof (typeof LEDGER_STATES)[K] & string;

export function ledgerStatuses<K extends LedgerKind>(
  kind: K,
  states: readonly AttemptState[],
): LedgerStatus<K>[] {
  const words = LEDGER_STATES[kind];
  return keysOf(words).filter((word) => isOneOf(states, words[word]));
}

/** A ledger's unfinished words: `windowed` count once older than the window, `always` at any age. */
export function unfinishedStatuses<K extends LedgerKind>(
  kind: K,
): { windowed: LedgerStatus<K>[]; always: LedgerStatus<K>[] } {
  const listed: readonly AttemptState[] = ATTEMPT_RULES[kind].unfinished;
  return {
    windowed: ledgerStatuses(
      kind,
      listed.filter((state) => state === "in_flight"),
    ),
    always: ledgerStatuses(
      kind,
      listed.filter((state) => state !== "in_flight"),
    ),
  };
}

/** The cutoff a kind's own queue reads with; null when the kind has no window. */
export function stuckBefore(kind: UnfinishedKind, now: Date): Date | null {
  const { stuckAfterMs } = ATTEMPT_RULES[kind];
  return stuckAfterMs > 0 ? new Date(now.getTime() - stuckAfterMs) : null;
}

export function raisedOnTodayBefore(kind: UnfinishedKind, now: Date): Date | null {
  const { todayAfterMs } = ATTEMPT_RULES[kind];
  return todayAfterMs > 0 ? new Date(now.getTime() - todayAfterMs) : null;
}

export const PAYMENT_CLAIM_STALE_AFTER_MS: number = ATTEMPT_RULES.payment_operation.stuckAfterMs;
