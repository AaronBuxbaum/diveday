import { HOUR_MS } from "@/lib/time/clock";

/**
 * The departure's clock: every window measured from a departure's due-out or
 * due-back time is one rung on one ladder here; callers ask a named function,
 * never spell an offset. A rung is an instant on the schedule, never a claim
 * about who is aboard (that is roll-call evidence; glossary "Departure clock").
 * Instants come from the caller's `now`; no zone is read.
 */

/**
 * The standing late-arrival buffer: every "has it sailed / is it back" question
 * allows an hour past the scheduled time (AGENTS.md). `hasSailed` settles the
 * boundary on `startsAt + 1h` exactly.
 */
export const DEPARTURE_BUFFER_MS = HOUR_MS;

type Anchor = "startsAt" | "endsAt";

/**
 * When a rung counts as crossed: `at` from its instant, `after` strictly after
 * (push is still live on its last millisecond).
 */
type Crossing = "at" | "after";

/**
 * **The ladder**: each rung is an instant on a departure's own schedule, an
 * offset from its scheduled start or end.
 *
 * - `week_out`: a week ahead, when the week-out reminder opens
 *   (ADR 20260721-scheduled-reminder-cadence).
 * - `desk_opens`: thirty-six hours ahead, when the arrivals desk starts
 *   showing the boat (today's remaining boats plus tomorrow's).
 * - `day_before`: a day ahead, when the dock-call reminder opens and the
 *   week-out one closes.
 * - `push_opens`: six hours ahead of the start, the morning of rather than the
 *   week before (ADR 20260804-manifest-web-push).
 * - `scheduled_start`: the scheduled start itself, when the last reminder
 *   bucket closes.
 * - `sailing_grace_over`: an hour past the scheduled start
 *   ({@link DEPARTURE_BUFFER_MS}); `hasSailed`.
 * - `desk_closes`: six hours past the start, strictly after which the arrivals
 *   desk drops the boat: a diver can still walk up with a question about a
 *   boat that left this morning.
 * - `back_grace_over`: an hour past the scheduled return; `hasReturned`.
 * - `stage_stale`: two hours past the scheduled return, strictly after which
 *   the crew's last stage word stops being repeated (a late boat, a busy crew).
 * - `recap_due`: four hours past the return, strictly after which the recap is due.
 * - `push_closes`: twelve hours past the end, strictly after which push is
 *   shut, so a late-running day still reaches the boat.
 * - `fly_safe_correction_closes`: a corrected no-fly time still matters until then.
 * - `rehearsal_clears`: the days a later boat counts for a no-fly time, plus one.
 */
const OFFSETS = {
  week_out: { anchor: "startsAt", ms: -7 * 24 * HOUR_MS, crossed: "at" },
  desk_opens: { anchor: "startsAt", ms: -36 * HOUR_MS, crossed: "at" },
  day_before: { anchor: "startsAt", ms: -24 * HOUR_MS, crossed: "at" },
  push_opens: { anchor: "startsAt", ms: -6 * HOUR_MS, crossed: "at" },
  scheduled_start: { anchor: "startsAt", ms: 0, crossed: "at" },
  sailing_grace_over: { anchor: "startsAt", ms: DEPARTURE_BUFFER_MS, crossed: "at" },
  desk_closes: { anchor: "startsAt", ms: 6 * HOUR_MS, crossed: "after" },
  back_grace_over: { anchor: "endsAt", ms: DEPARTURE_BUFFER_MS, crossed: "at" },
  stage_stale: { anchor: "endsAt", ms: 2 * DEPARTURE_BUFFER_MS, crossed: "after" },
  recap_due: { anchor: "endsAt", ms: 4 * HOUR_MS, crossed: "after" },
  push_closes: { anchor: "endsAt", ms: 12 * HOUR_MS, crossed: "after" },
  fly_safe_correction_closes: { anchor: "endsAt", ms: 48 * HOUR_MS, crossed: "after" },
  rehearsal_clears: { anchor: "endsAt", ms: 72 * HOUR_MS, crossed: "at" },
} as const satisfies Record<string, { anchor: Anchor; ms: number; crossed: Crossing }>;

export type DepartureRung = keyof typeof OFFSETS;

/** The scheduled instants a rung is measured from; a question names only the one its rung needs. */
export type RungAnchors<R extends DepartureRung> = Record<(typeof OFFSETS)[R]["anchor"], Date>;

/** The offset of a rung from its anchor, for a module that must name the delay (the recap's). */
export function rungOffsetMs(rung: DepartureRung): number {
  return OFFSETS[rung].ms;
}

/** The instant a rung falls on for these scheduled times. */
export function rungTime<R extends DepartureRung>(rung: R, anchors: RungAnchors<R>): Date {
  const { anchor, ms }: { anchor: keyof RungAnchors<R>; ms: number } = OFFSETS[rung];
  const base: Date = anchors[anchor];
  return new Date(base.getTime() + ms);
}

/** Whether `now` is past the rung. A raw rung is not a question; only the named questions' homes call it. */
export function hasCrossed<R extends DepartureRung>(
  rung: R,
  anchors: RungAnchors<R>,
  now: Date,
): boolean {
  const at = rungTime(rung, anchors).getTime();
  return OFFSETS[rung].crossed === "at" ? now.getTime() >= at : now.getTime() > at;
}

/**
 * **Where a departure is on its own schedule.** The phase begins when the rung
 * beside it is crossed and lasts until the next one is.
 *
 * - `ahead`: more than a week out.
 * - `week_out` (`week_out`), `day_before` (`day_before`), `morning_of`
 *   (`push_opens`): the run-up.
 * - `due_out` (`scheduled_start`): due out, inside the hour of grace. The schedule's word,
 *   not the dock's: a boat tied up waiting for a late diver is still `due_out`.
 * - `scheduled_out` (`sailing_grace_over`): the schedule says the boat has
 *   gone and is not yet due back.
 * - `scheduled_back` (`back_grace_over`): the schedule says it is back; the
 *   recap is not due yet.
 * - `recap_due` (`recap_due`): the recap is due and manifest push still live.
 * - `past` (`push_closes`): the departure's day is over.
 *
 * These rungs keep this order for every departure. The arrivals desk and the
 * stage's shelf life are rungs, not phases: they order differently by trip length.
 */
const PHASES = [
  ["week_out", "week_out"],
  ["day_before", "day_before"],
  ["morning_of", "push_opens"],
  ["due_out", "scheduled_start"],
  ["scheduled_out", "sailing_grace_over"],
  ["scheduled_back", "back_grace_over"],
  ["recap_due", "recap_due"],
  ["past", "push_closes"],
] as const satisfies readonly (readonly [string, DepartureRung])[];

export type DeparturePhase = "ahead" | (typeof PHASES)[number][0];

/** The phases in order, `ahead` first. */
export const DEPARTURE_PHASES: readonly DeparturePhase[] = [
  "ahead",
  ...PHASES.map(([phase]) => phase),
];

/** A departure's scheduled instants. */
export type DepartureSchedule = { startsAt: Date; endsAt: Date };

/** The schedule the ladder reads; an end at or before the start is read as ending when it starts. */
function ladderSchedule(trip: DepartureSchedule): DepartureSchedule {
  return trip.endsAt.getTime() > trip.startsAt.getTime()
    ? trip
    : { startsAt: trip.startsAt, endsAt: trip.startsAt };
}

/** Where this departure is on its own schedule at `now`. */
export function departurePhase(trip: DepartureSchedule, now: Date): DeparturePhase {
  const schedule = ladderSchedule(trip);
  let phase: DeparturePhase = "ahead";
  for (const [next, rung] of PHASES) {
    if (!hasCrossed(rung, schedule, now)) break;
    phase = next;
  }
  return phase;
}

/**
 * **Is manifest push live?** From `push_opens` until `push_closes` after the
 * trip's own end: the phases `morning_of` through `recap_due`.
 */
export function pushIsLive(trip: DepartureSchedule, now: Date): boolean {
  const phase = DEPARTURE_PHASES.indexOf(departurePhase(trip, now));
  return (
    phase >= DEPARTURE_PHASES.indexOf("morning_of") &&
    phase <= DEPARTURE_PHASES.indexOf("recap_due")
  );
}

/**
 * **Is the automatic recap due?** Strictly past the scheduled return plus the
 * recap's delay. Staff may send one by hand before this.
 */
export function recapIsDue(endsAt: Date, now: Date): boolean {
  return hasCrossed("recap_due", { endsAt }, now);
}

/**
 * Has the crew's last stage word gone stale? Not `hasReturned`: what expires is
 * DiveDay's licence to repeat the word, not the boat's claim to be out.
 */
export function stageIsStale(endsAt: Date, now: Date): boolean {
  return hasCrossed("stage_stale", { endsAt }, now);
}

/** Both bounds inclusive: the departures a query reads for one instant. */
export type DepartureWindow = { from: Date; to: Date };

/**
 * **The arrivals window**: the departures the counter shows at `now`, from
 * `desk_opens` before each boat to `desk_closes` after it, turned round into
 * the bounds a query on `startsAt` reads. Never wider than the operational
 * horizon going forward (`arrivalsWindowIsInsideHorizon`).
 */
export function arrivalsWindow(now: Date): DepartureWindow {
  return {
    from: new Date(now.getTime() - rungOffsetMs("desk_closes")),
    to: new Date(now.getTime() - rungOffsetMs("desk_opens")),
  };
}
