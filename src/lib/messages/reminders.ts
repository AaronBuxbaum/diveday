/**
 * Pre-trip reminder cadences: which reminder is due now. Sending and dedup are
 * `src/features/messages/reminders.ts`; a cron drives the clock (ADR 20260721-scheduled-reminder-cadence).
 */

import type { ChecklistState } from "@/lib/boarding/readiness-summary";
import type { NotificationDeliveryKind } from "@/lib/messages/once-only-delivery-kinds";
import { HOUR_MS } from "@/lib/time/clock";
import { hasCrossed, rungOffsetMs } from "@/lib/trips/departure-clock";

export type ReminderKind = Extract<
  NotificationDeliveryKind,
  "trip_reminder_7d" | "trip_reminder_24h"
>;

/** The departure-clock rungs a reminder opens on. */
type ReminderRung = "week_out" | "day_before";

export type ReminderCadence = {
  kind: ReminderKind;
  /** The rung on the departure's clock at which this reminder becomes due. */
  rung: ReminderRung;
  /** How long before departure that is, in hours: the rung, read as a lead time. */
  hoursBefore: number;
};

function cadenceOn(kind: ReminderKind, rung: ReminderRung): ReminderCadence {
  return { kind, rung, hoursBefore: -rungOffsetMs(rung) / HOUR_MS };
}

/** Loosest first, the order of their rungs on the departure clock. */
export const TRIP_REMINDER_CADENCES: readonly ReminderCadence[] = [
  cadenceOn("trip_reminder_7d", "week_out"),
  cadenceOn("trip_reminder_24h", "day_before"),
];

/** The widest lead time any cadence needs — how far ahead a scan must look. */
export const MAX_REMINDER_LEAD_HOURS = TRIP_REMINDER_CADENCES.reduce(
  (max, c) => Math.max(max, c.hoursBefore),
  0,
);

export type DueReminderInput = {
  startsAt: Date;
  now: Date;
  /** Reminder kinds already delivered for this booking. */
  sentKinds: ReadonlySet<string>;
  /** When the seat was booked: a fresh confirmation stands in for the week-out nudge. */
  bookedAt?: Date;
};

/** How long a fresh confirmation stands in for the week-out nudge; the night-before brief always goes. */
const WEEK_OUT_AFTER_BOOKING_MS = 48 * HOUR_MS;

/**
 * The single reminder due now, or null. Rungs partition the run-up into half-open buckets, so a late
 * booking gets only the accurate 24-hour text. Sent kinds skip; nothing fires after departure.
 */
export function dueReminder(input: DueReminderInput): ReminderCadence | null {
  const departure = { startsAt: input.startsAt };
  for (const [index, current] of TRIP_REMINDER_CADENCES.entries()) {
    const closesOn = TRIP_REMINDER_CADENCES[index + 1]?.rung ?? "scheduled_start";
    if (!hasCrossed(current.rung, departure, input.now)) continue;
    if (hasCrossed(closesOn, departure, input.now)) continue;
    if (input.sentKinds.has(current.kind)) continue;
    if (current.kind === "trip_reminder_7d" && bookedRecently(input)) continue;
    return current;
  }
  return null;
}

function bookedRecently({ bookedAt, now }: DueReminderInput): boolean {
  if (!bookedAt) return false;
  const since = now.getTime() - bookedAt.getTime();
  return since >= 0 && since < WEEK_OUT_AFTER_BOOKING_MS;
}

/** When the next reminder goes out, or null; one already due waits for the daily run and names no time. */
export function nextReminderAt(input: DueReminderInput): Date | null {
  for (const cadence of TRIP_REMINDER_CADENCES) {
    if (input.sentKinds.has(cadence.kind)) continue;
    const at = new Date(input.startsAt.getTime() - cadence.hoursBefore * HOUR_MS);
    if (at.getTime() > input.now.getTime()) return at;
  }
  return null;
}

/** One row of the rhythm table: whether a cadence sends regardless of the to-do list. */
export type ReminderRhythmRule = {
  kind: ReminderKind;
  unconditional: boolean;
  /** Why this row reads the way it does; prose for a human, never rendered. */
  why: string;
};

/**
 * Which reminders depend on the remaining action: the 7-day nudge carries only the to-do list; the
 * 24-hour reminder carries the dock call time, so it always sends.
 */
export const TRIP_REMINDER_RHYTHM: Record<ReminderKind, ReminderRhythmRule> = {
  trip_reminder_7d: {
    kind: "trip_reminder_7d",
    unconditional: false,
    why: "the week-out nudge is the diver's own to-do list and nothing else",
  },
  trip_reminder_24h: {
    kind: "trip_reminder_24h",
    unconditional: true,
    why: "the dock call time is new utility whatever is settled",
  },
};

/**
 * Does this reminder earn its send? Fails toward sending, since its regression is silence: suppresses
 * only when every checklist item is `done` (a `null`, empty or `waiting` checklist sends). Writes
 * nothing when it says no, so the cadence re-arms. Takes item states, not outstanding codes: a
 * `setup`-collapsed checklist has no codes and must not read as done.
 */
export function reminderEarnsItsSend(
  kind: ReminderKind,
  checklist: readonly { state: ChecklistState }[] | null,
  options: {
    /** A student's learning materials not marked done (ADR 20261008-course-learning-materials): a to-do. */
    courseMaterialsDue?: boolean;
    /** False when the week-out reminder is off (ADR 20261005-optional-shop-features): silences only an empty list. */
    weekOutHello?: boolean;
  } = {},
): boolean {
  if (TRIP_REMINDER_RHYTHM[kind].unconditional) return true;
  if (options.courseMaterialsDue) return true;
  if (!checklist) return true;
  if (checklist.length === 0) return options.weekOutHello !== false;
  return !checklist.every((item) => item.state === "done");
}
