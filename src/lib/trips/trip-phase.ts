import { DAY_MS } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";
import { rungTime } from "./departure-clock";
import { meetingDayWindows, onTheWaterDay } from "./trip-days";
import type { TripStage } from "./trip-stages";
import { hasReturned, hasSailed } from "./trips";

/**
 * Where a departure is in its own day: Prep, Check-in, Aboard, Back (ADR
 * 20261001-logbook). Orientation for layout, never a word on screen; a chip
 * prints {@link boatStageOf}.
 *
 * The crew's raw tap beats the clock while it speaks (never `liveStageOf`: dropping
 * a late boat's tap would turn it Back exactly when it is overdue). A tap never
 * finishes a departure sooner than silence would: only `home` from the last day
 * makes it Back. With no tap: Prep before its shop-local day, Check-in until
 * departure, Aboard until `hasReturned`, then Back. A run with meeting windows is
 * Aboard only inside them. A cancelled departure has no phase.
 */
/** One meeting window of a multi-day run (`trip-days.ts`); optional on every reader. */
export type MeetingWindow = { startsAt: Date; endsAt: Date };

export const TRIP_PHASES = ["prep", "checkin", "aboard", "back"] as const;

export type TripPhase = (typeof TRIP_PHASES)[number];

export function tripPhaseOf({
  startsAt,
  endsAt,
  now,
  timeZone,
  stage,
  cancelled,
  meetingWindows,
}: {
  startsAt: Date;
  endsAt: Date;
  now: Date;
  /** The shop's zone: "the departure's day" is the shop's calendar day. */
  timeZone: string;
  meetingWindows?: readonly MeetingWindow[];
  /** The crew's latest tap on the manifest, whatever its age (`latestTripStage`). */
  stage: { stage: TripStage; recordedAt: Date } | null;
  cancelled: boolean;
}): TripPhase | null {
  if (cancelled) return null;
  const departureDay = shopDayBounds(startsAt, timeZone);
  const reading = stage
    ? readTap({ startsAt, endsAt, now, timeZone, tap: stage, meetingWindows })
    : null;
  if (reading === "final_home") return "back";
  // A word that still speaks is Aboard. A `home` from an earlier day of a
  // course is the crew tying up for the night: the clock answers.
  if (reading === "speaks" && stage?.stage !== "home") return "aboard";
  if (hasReturned(endsAt, now)) return "back";
  if (meetingWindows && meetingWindows.length > 1) {
    // A run with real meeting days is out only inside one of them.
    const days = meetingDayWindows({ startsAt, endsAt }, meetingWindows);
    if (onTheWaterDay(days, now)) return "aboard";
    const next = days.find((day) => day.startsAt.getTime() > now.getTime());
    if (next) {
      return now.getTime() >= shopDayBounds(next.startsAt, timeZone).from.getTime()
        ? "checkin"
        : "prep";
    }
  }
  if (now.getTime() >= startsAt.getTime()) return "aboard";
  if (now.getTime() >= departureDay.from.getTime()) return "checkin";
  return "prep";
}

/**
 * The one word a chip says about where a departure is: the crew's own tap, or
 * nothing. Today, the header and the manifest strip all read it; a clock's
 * "Aboard" is never printed, being a claim about where people are nobody made.
 *
 * - A tap from before the departure's shop day says nothing.
 * - `home` from the last day stays said.
 * - Any other last-day word speaks until both that shop day and `hasReturned`
 *   have passed, so a late boat keeps its word and a forgotten Home does not linger.
 * - On a multi-day course an earlier day's word speaks only on its own day.
 */
export function boatStageOf<R extends { stage: TripStage; recordedAt: Date }>({
  startsAt,
  endsAt,
  now,
  timeZone,
  stage,
  cancelled,
  meetingWindows,
}: {
  startsAt: Date;
  endsAt: Date;
  now: Date;
  timeZone: string;
  /** The crew's latest tap on the manifest, whatever its age (`latestTripStage`). */
  stage: R | null;
  cancelled: boolean;
  meetingWindows?: readonly MeetingWindow[];
}): R | null {
  if (cancelled || !stage) return null;
  return readTap({ startsAt, endsAt, now, timeZone, tap: stage, meetingWindows }) === null
    ? null
    : stage;
}

/**
 * Whether one tap still speaks, the rule {@link tripPhaseOf} and {@link boatStageOf}
 * share. A departure shorter than a day is one sailing even across midnight; a
 * longer one's last day is the shop day `endsAt` falls on.
 */
function readTap({
  startsAt,
  endsAt,
  now,
  timeZone,
  tap,
  meetingWindows = [],
}: {
  startsAt: Date;
  endsAt: Date;
  now: Date;
  timeZone: string;
  tap: { stage: TripStage; recordedAt: Date };
  meetingWindows?: readonly MeetingWindow[];
}): "final_home" | "speaks" | null {
  const at = tap.recordedAt.getTime();
  if (at < shopDayBounds(startsAt, timeZone).from.getTime()) return null;
  const returnDay = shopDayBounds(endsAt, timeZone);
  const oneSailing = endsAt.getTime() - startsAt.getTime() < DAY_MS;
  // The last day begins where the last window does when earlier: a 22:00–02:00 night's 23:30 Home is the run's last word.
  const lastWindow = meetingWindows.reduce<MeetingWindow | null>(
    (latest, window) => (!latest || window.endsAt > latest.endsAt ? window : latest),
    null,
  );
  const lastDayFrom = oneSailing
    ? returnDay.from.getTime()
    : Math.min(
        returnDay.from.getTime(),
        lastWindow?.startsAt.getTime() ?? Number.POSITIVE_INFINITY,
      );
  const fromLastDay = oneSailing || at >= lastDayFrom;
  if (fromLastDay && tap.stage === "home") return "final_home";
  // One sailing holds its word to the end of the day it left on (or was said), or `hasReturned` if later.
  const lastDayEnd = oneSailing
    ? shopDayBounds(new Date(Math.max(startsAt.getTime(), at)), timeZone).to
    : returnDay.to;
  const until = fromLastDay
    ? Math.max(lastDayEnd.getTime(), rungTime("back_grace_over", { endsAt }).getTime())
    : earlierDayEnd(tap.recordedAt, timeZone, meetingWindows);
  return now.getTime() < until ? "speaks" : null;
}

/** Where an earlier day's tap stops speaking: its shop day's end, or its meeting window's end if later. */
function earlierDayEnd(
  recordedAt: Date,
  timeZone: string,
  meetingWindows: readonly MeetingWindow[],
): number {
  const dayEnd = shopDayBounds(recordedAt, timeZone).to.getTime();
  const at = recordedAt.getTime();
  const inside = meetingWindows.find(
    (window) => window.startsAt.getTime() <= at && at < window.endsAt.getTime(),
  );
  return Math.max(dayEnd, inside?.endsAt.getTime() ?? dayEnd);
}

/**
 * Whether the desk may say check-in is open: the clock's Check-in phase while
 * the crew have said nothing. Never a stage word, so it cannot compete with the chip.
 */
export function checkInOpen(input: Parameters<typeof tripPhaseOf>[0]): boolean {
  return tripPhaseOf(input) === "checkin" && boatStageOf(input) === null;
}

/** The crew said Home on the final meeting day; the clock alone never says this. */
export function finalHomeSaid(input: Parameters<typeof tripPhaseOf>[0]): boolean {
  return (
    !input.cancelled &&
    input.stage !== null &&
    readTap({ ...input, tap: input.stage }) === "final_home"
  );
}

/**
 * A departure page's readings of where the boat is, from one input.
 *
 * A departure is not finished while the roll call still lacks a diver
 * (`unaccountedFor`, from `listUnaccountedForByTrip`): the clock and a stale tap
 * must not file someone possibly in the water under "Sailed". Only the crew's
 * `home` from the last day finishes it, and the record then names the seat.
 */
export function departureStage<R extends { stage: TripStage; recordedAt: Date }>(
  input: Parameters<typeof boatStageOf<R>>[0] & { unaccountedFor?: boolean },
): { shown: R | null; finished: boolean; sailed: boolean; checkInOpen: boolean } {
  const { unaccountedFor = false, ...reading } = input;
  const homeSaid = finalHomeSaid(reading);
  return {
    shown: boatStageOf(reading),
    finished: tripPhaseOf(reading) === "back" && (homeSaid || !unaccountedFor),
    sailed: departureSailed(reading),
    checkInOpen: checkInOpen(reading),
  };
}

/** The crew's words that mean the boat is off the dock and not yet tied up. */
export const AT_SEA_STAGES: ReadonlySet<TripStage> = new Set(["underway", "surface", "heading_in"]);

/**
 * Has this departure left the dock? Then nothing is for sale or still to pack.
 * Back is sailed; otherwise a speaking crew word answers; with none, the clock
 * answers for a single sailing (`hasSailed`), never for a course. Boarding
 * yields to the clock as silence does, so a forgotten follow-up does not hold
 * the boat at the dock all day.
 */
export function departureSailed(input: Parameters<typeof tripPhaseOf>[0]): boolean {
  const phase = tripPhaseOf(input);
  if (phase === "back") return true;
  if (phase !== "aboard") return false;
  const shown = boatStageOf(input);
  if (shown && AT_SEA_STAGES.has(shown.stage)) return true;
  if (shown && shown.stage !== "boarding") return false;
  return (
    input.endsAt.getTime() - input.startsAt.getTime() < DAY_MS &&
    hasSailed(input.startsAt, input.now)
  );
}

/** The "Left aboard" form opens from "Heading in" and on a departure that is back. */
export function leftAboardOpen(input: Parameters<typeof tripPhaseOf>[0]): boolean {
  if (tripPhaseOf(input) === "back") return true;
  const shown = boatStageOf(input);
  return shown?.stage === "heading_in" || shown?.stage === "home";
}
