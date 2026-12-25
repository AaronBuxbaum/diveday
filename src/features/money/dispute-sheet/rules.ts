import type { OrderStatus } from "@/db/schema";
import type { RollCallEventStatus } from "@/lib/boarding/roll-call";
import {
  compareAuditMarkOrder,
  compareMarkOrder,
  type RollCallCheckpoint,
  rollCallCheckpoints,
} from "@/lib/boarding/roll-call";
import { isOneOf } from "@/lib/platform/is-one-of";
import { isRecord } from "@/lib/platform/unknown-value";

/**
 * What a shop shows a card network for a disputed seat. The sheet leaves the shop, so this file is
 * the only place that decides what may appear: narrow input types, output built field by field
 * (nothing spread), and activity lines from an allowlist of codes.
 */

/** How a release came to be on file, as the page words it. */
export type DisputeSignatureMethod = "online" | "counter" | "imported";

/** One roll-call checkpoint's standing result on this seat. */
export type DisputeRollCallResult = "boarded" | "not_boarded" | "not_recorded" | "conflicting";

/**
 * Only codes a writer ties to this seat, by `booking_id` or, for the diver's own cancel, by trip and
 * actor. Departure lines carry neither handle; notes, identity and medical lines stay off.
 */
export const DISPUTE_ACTIVITY_CODES = [
  "counter_check_in",
  "counter_check_in_undone",
  "booking_no_show",
  "booking_no_show_undone",
  "booking_no_show_boarded",
  "booking_no_show_missing_after_dive",
  "seat_self_cancelled",
  "seat_self_refunded",
  "seat_refunded",
  "seat_payment_kept",
  "payment_waived",
  "payment_marked_refunded",
  "payment_balance_written_off",
  "party_marked_paid",
  "dashboard_refund_matched",
] as const;

/**
 * Lines whose actor is the diver themselves (their own trip link). The sheet
 * prints the booked name it already carries, never a name read off the row.
 */
const DIVER_ACTOR_CODES: ReadonlySet<string> = new Set([
  "seat_self_cancelled",
  "seat_self_refunded",
]);

type DisputeActivityCode = (typeof DISPUTE_ACTIVITY_CODES)[number];

function isDisputeActivityCode(value: string): value is DisputeActivityCode {
  return isOneOf(DISPUTE_ACTIVITY_CODES, value);
}

type DisputeOrderInput = {
  description: string;
  status: OrderStatus;
  currency: string;
  totalCents: number;
  taxCents: number;
  amountPaidCents: number;
  refundedCents: number;
  createdAt: Date;
  paidAt: Date | null;
  lines: readonly {
    description: string;
    kind: string;
    quantity: number;
    unitAmountCents: number;
  }[];
};

/** The signed release, by the fields the sheet may know about and no others. */
type DisputeWaiverInput = {
  signedAt: Date | null;
  signedName: string | null;
  signatureMethod: string | null;
  templateTitle: string;
  templateVersion: number;
};

type DisputeRollCallEventInput = {
  evidenceConflict?: boolean;
  statementStatus: RollCallEventStatus;
  checkpoint: string;
  status: RollCallEventStatus;
  occurredAt: Date;
  createdAt: Date;
  seq: number;
  recordedByName: string;
  /** `offline` means `occurredAt` is a phone's clock, not this server's. */
  source: "live" | "offline";
};

type DisputeArrivalEventInput = {
  status: "arrived" | "cleared";
  occurredAt: Date;
  createdAt: Date;
  seq: number;
  recordedByName: string;
  source: "live" | "offline";
};

type DisputeActivityInput = {
  code: string;
  params: unknown;
  occurredAt: Date;
  seq: number;
};

export type DisputeSheetInput = {
  shopName: string;
  timezone: string;
  generatedAt: Date;
  diverName: string;
  /** A held seat's waiver is not this diver's evidence. */
  identityHeld: boolean;
  trip: { title: string; startsAt: Date; plannedDives: number };
  order: DisputeOrderInput;
  /** The newest signed release at or before the departure, or none. */
  waiver: DisputeWaiverInput | null;
  arrivalEvents: readonly DisputeArrivalEventInput[];
  rollCallEvents: readonly DisputeRollCallEventInput[];
  activity: readonly DisputeActivityInput[];
};

export type DisputeSheet = {
  shopName: string;
  timezone: string;
  generatedAt: Date;
  diverName: string;
  trip: { title: string; startsAt: Date };
  order: {
    description: string;
    status: OrderStatus;
    currency: string;
    totalCents: number;
    taxCents: number;
    amountPaidCents: number;
    refundedCents: number;
    createdAt: Date;
    paidAt: Date | null;
    lines: { description: string; kind: string; quantity: number; unitAmountCents: number }[];
  };
  /** Null is a stated absence: nothing signed before departure, or a held seat. */
  waiver: {
    signedAt: Date;
    signedName: string | null;
    method: DisputeSignatureMethod;
    templateTitle: string;
    templateVersion: number;
  } | null;
  /** Null when no arrival stands: never tapped in, or the tap was taken back. */
  checkIn: { at: Date; recordedByName: string; offline: boolean } | null;
  /** One row per checkpoint of the departure, in sailing order, recorded or not. */
  rollCall: {
    checkpoint: RollCallCheckpoint;
    result: DisputeRollCallResult;
    at: Date | null;
    recordedByName: string | null;
    /** The time is the recording phone's clock, set while it had no signal. */
    offline: boolean;
  }[];
  activity: {
    code: DisputeActivityCode;
    params: { actor?: string; diver?: string };
    at: Date;
  }[];
};

/** ADR 20260815-roll-call-order-is-a-property-of-the-data */
function newestFirst<T extends { occurredAt: Date; createdAt: Date; seq: number }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort((a, b) => compareAuditMarkOrder(b, a));
}

function signatureMethodOf(method: string | null): DisputeSignatureMethod {
  if (method === "imported") return "imported";
  if (method?.startsWith("in_person")) return "counter";
  return "online";
}

/**
 * The two names a trail sentence needs; any other param is dropped. The diver
 * is always the sheet's own name for the diver: a held seat's row was written
 * with the matched person's name, which is not who booked.
 */
function sentenceNames(
  code: string,
  raw: unknown,
  diverName: string,
): { actor?: string; diver?: string } {
  const names: { actor?: string; diver?: string } = {};
  if (!isRecord(raw) || Array.isArray(raw)) return names;
  if (DIVER_ACTOR_CODES.has(code)) names.actor = diverName;
  else if (typeof raw.actor === "string") names.actor = raw.actor;
  if (typeof raw.diver === "string") names.diver = diverName;
  return names;
}

export function assembleDisputeSheet(input: DisputeSheetInput): DisputeSheet {
  const { order, trip } = input;

  // A pending link names no signing instant and is not evidence.
  const waiver =
    !input.identityHeld && input.waiver?.signedAt
      ? {
          signedAt: input.waiver.signedAt,
          signedName: input.waiver.signedName,
          method: signatureMethodOf(input.waiver.signatureMethod),
          templateTitle: input.waiver.templateTitle,
          templateVersion: input.waiver.templateVersion,
        }
      : null;

  // The newest arrival event stands; a newest `cleared` is the desk taking the
  // tap back, which leaves no check-in to show.
  const [standingArrival] = newestFirst(input.arrivalEvents);
  const checkIn =
    standingArrival?.status === "arrived"
      ? {
          at: standingArrival.occurredAt,
          recordedByName: standingArrival.recordedByName,
          offline: standingArrival.source === "offline",
        }
      : null;

  // The latest materialization carries the effective causal result. Its raw
  // reporter/time describe only its original statement, never a different
  // result projected from another device’s standing evidence.
  const rollCall = rollCallCheckpoints(trip.plannedDives).map((checkpoint) => {
    const [standing] = input.rollCallEvents
      .filter((event) => event.checkpoint === checkpoint)
      .sort((a, b) => compareMarkOrder(b, a));
    if (standing?.evidenceConflict)
      return {
        checkpoint,
        result: "conflicting" as const,
        at: null,
        recordedByName: null,
        offline: false,
      };
    if (!standing || standing.status === "cleared") {
      return {
        checkpoint,
        result: "not_recorded" as const,
        at: null,
        recordedByName: null,
        offline: false,
      };
    }
    return {
      checkpoint,
      result: standing.status,
      at: standing.status === standing.statementStatus ? standing.occurredAt : null,
      recordedByName: standing.status === standing.statementStatus ? standing.recordedByName : null,
      offline: standing.status === standing.statementStatus && standing.source === "offline",
    };
  });

  const activity = newestFirst(
    input.activity.map((line) => ({ ...line, createdAt: line.occurredAt })),
  ).flatMap((line) =>
    isDisputeActivityCode(line.code) && !(input.identityHeld && DIVER_ACTOR_CODES.has(line.code))
      ? [
          {
            code: line.code,
            params: sentenceNames(line.code, line.params, input.diverName),
            at: line.occurredAt,
          },
        ]
      : [],
  );

  return {
    shopName: input.shopName,
    timezone: input.timezone,
    generatedAt: input.generatedAt,
    diverName: input.diverName,
    trip: { title: trip.title, startsAt: trip.startsAt },
    order: {
      description: order.description,
      status: order.status,
      currency: order.currency,
      totalCents: order.totalCents,
      taxCents: order.taxCents,
      amountPaidCents: order.amountPaidCents,
      refundedCents: order.refundedCents,
      createdAt: order.createdAt,
      paidAt: order.paidAt,
      lines: order.lines.map((line) => ({
        description: line.description,
        kind: line.kind,
        quantity: line.quantity,
        unitAmountCents: line.unitAmountCents,
      })),
    },
    waiver,
    checkIn,
    rollCall,
    // Oldest first on paper: a dispute reads as a story, not a feed.
    activity: activity.reverse(),
  };
}
