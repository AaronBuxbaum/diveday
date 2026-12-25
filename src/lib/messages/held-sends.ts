import { z } from "zod";
import {
  DEPARTURE_NOTE_MAX,
  departureNoteProblem,
  foldDepartureNote,
} from "@/lib/trips/departure-notes";

/**
 * A send you can take back (ADR 20260906-before-you-ask, decision 2): an eight-second hold held as a
 * server row, so closing the tab does not stop it and Undo deletes it. Payloads are ids only (a
 * departure note also carries its line), joined at send time, so erasure needs no sweep here.
 */
export const SEND_HOLD_MS = 8_000;

/** How early a release may run, so clock skew does not turn zero into "not yet". */
const SEND_HOLD_TOLERANCE_MS = 750;

const HELD_SEND_KINDS = [
  "waiver_send",
  "seat_offer",
  "trip_rescheduled",
  "departure_note",
  "counter_payment",
  "conditions_notice",
  "back_on_notice",
] as const;
export type HeldSendKind = (typeof HELD_SEND_KINDS)[number];

const WAIVER_SEND_SURFACES = ["today", "roster", "diver", "counter"] as const;

const waiverSendPayload = z
  .object({
    kind: z.literal("waiver_send"),
    bookingIds: z.array(z.uuid()).max(200),
    personId: z.uuid().optional(),
    /** The channel the staffer tapped. `link` never holds — it is a copy, not a send. */
    channel: z.enum(["email", "sms", "link"]),
    surface: z.enum(WAIVER_SEND_SURFACES),
    tripId: z.uuid().optional(),
    /** The counter rental's ticket a `counter` send was made from, when there is one yet. */
    ticketId: z.uuid().optional(),
    /** Copy link: a parent or guardian is at the counter to co-sign a minor's seatless release. */
    guardianPresent: z.literal(true).optional(),
  })
  // Nobody to send to: refused so no row is held.
  .refine((payload) => payload.bookingIds.length > 0 || payload.personId !== undefined, {
    message: "empty_batch",
  });

/**
 * Offer a seat (ADR 20261017-one-interest-with-a-scope), ids only. A `discount` makes it the
 * last-minute deal: exactly one of percent or fixed amount.
 */
const seatOfferPayload = z.object({
  kind: z.literal("seat_offer"),
  tripId: z.uuid(),
  interestIds: z.array(z.uuid()).min(1).max(500),
  discount: z
    .union([
      z.strictObject({ percent: z.number().int().min(1).max(100) }),
      z.strictObject({ amountCents: z.number().int().positive() }),
    ])
    .optional(),
});

/**
 * Telling booked divers a departure moved, held by the move itself. `previousStartsAt` comes from
 * `trips.divers_told_starts_at`, never a form; the rest is read at send time.
 */
const tripRescheduledPayload = z.object({
  kind: z.literal("trip_rescheduled"),
  tripId: z.uuid(),
  previousStartsAt: z.iso.datetime({ offset: true }),
  /** The meeting point moved; with an unchanged start, it is all that moved. */
  meetingPointMoved: z.boolean(),
});

/** A note to everyone on a departure: the one payload with words, checked by `departureNoteProblem`. */
const departureNotePayload = z.object({
  kind: z.literal("departure_note"),
  tripId: z.uuid(),
  body: z
    .string()
    .max(DEPARTURE_NOTE_MAX * 4)
    .transform(foldDepartureNote)
    .refine((body) => departureNoteProblem(body) === null, { message: "note_refused" }),
});

/**
 * Cash or card machine at the counter (H-20260906-diveday-fill-already-knows): the same hold so a
 * mis-tap is undone before money is recorded; the amount is read at record time.
 */
/** The divers hear the crew's conditions call: a published hold, or "we're going". */
const conditionsNoticePayload = z.object({
  kind: z.literal("conditions_notice"),
  tripId: z.uuid(),
  call: z.enum(["hold", "going"]),
  calledAt: z.iso.datetime({ offset: true }),
});

const backOnNoticePayload = z.object({
  kind: z.literal("back_on_notice"),
  tripId: z.uuid(),
  backOnAt: z.iso.datetime({ offset: true }),
});

const counterPaymentPayload = z.object({
  kind: z.literal("counter_payment"),
  orderId: z.uuid(),
  collection: z.enum(["cash", "card_machine"]),
  /** The tap time, recorded as `paid_at` even when the sweep records it after midnight. */
  heldAt: z.iso.datetime({ offset: true }),
});

export const heldSendPayloadSchema = z.discriminatedUnion("kind", [
  waiverSendPayload,
  seatOfferPayload,
  tripRescheduledPayload,
  departureNotePayload,
  counterPaymentPayload,
  conditionsNoticePayload,
  backOnNoticePayload,
]);

export type HeldSendPayload = z.infer<typeof heldSendPayloadSchema>;
export type TripRescheduledPayload = z.infer<typeof tripRescheduledPayload>;
export type CounterPaymentPayload = z.infer<typeof counterPaymentPayload>;
export type BackOnNoticePayload = z.infer<typeof backOnNoticePayload>;
export type ConditionsNoticePayload = z.infer<typeof conditionsNoticePayload>;

/**
 * Two moves inside one hold are one message: the earliest "before" time, and the meeting point if
 * either moved it. Null when nothing changed from what divers were told.
 */
export function mergeRescheduleHolds(
  pending: TripRescheduledPayload[],
  next: TripRescheduledPayload,
  currentStartsAt: Date,
): TripRescheduledPayload | null {
  const all = [...pending.filter((held) => held.tripId === next.tripId), next];
  const told = all.reduce((earliest, held) =>
    Date.parse(held.previousStartsAt) < Date.parse(earliest.previousStartsAt) ? held : earliest,
  );
  const meetingPointMoved = all.some((held) => held.meetingPointMoved);
  if (Date.parse(told.previousStartsAt) === currentStartsAt.getTime() && !meetingPointMoved) {
    return null;
  }
  return {
    kind: "trip_rescheduled",
    tripId: next.tripId,
    previousStartsAt: told.previousStartsAt,
    meetingPointMoved,
  };
}

/** When a send held at `now` leaves. A `link` channel never waits. */
export function heldSendRunAt(payload: HeldSendPayload, now: Date, holdMs = SEND_HOLD_MS): Date {
  const immediate = payload.kind === "waiver_send" && payload.channel === "link";
  return new Date(now.getTime() + (immediate ? 0 : holdMs));
}

/** Whether a held send may leave now — its hold has drained, give or take skew. */
export function isHeldSendDue(
  runAt: Date,
  now: Date,
  toleranceMs = SEND_HOLD_TOLERANCE_MS,
): boolean {
  return runAt.getTime() - toleranceMs <= now.getTime();
}

/** Seconds still to count, from a hold's length and how much of it has run. */
export function heldSendSecondsLeft(holdMs: number, elapsedMs: number): number {
  return Math.max(0, Math.ceil((holdMs - elapsedMs) / 1000));
}
