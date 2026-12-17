/**
 * Roll-call results read day by day (ADR 20261104-roll-call-by-meeting-day); every reader folds here.
 * - Missing stays missing until counted again ({@link seenAfter}, {@link carriedMissing}).
 * - An undo reaches back only to the earlier-day `not_boarded` it names (`retracts`); any other
 *   `cleared` takes back its own day's mark.
 */

export type RollCallStatus = "boarded" | "not_boarded" | "cleared";

/** One result, with the subject it is about and its meeting day (0-based). */
export type DayMark = {
  subject: string;
  checkpoint: string;
  status: RollCallStatus;
  day: number;
  evidenceConflict?: boolean;
  /** The stored event's id, which a later `cleared` may name. */
  id?: string;
  /** On a `cleared`: the id of the event it takes back (`retracts_event_id`). */
  retracts?: string | null;
};

const keyOf = (subject: string, checkpoint: string) => `${subject}\u0000${checkpoint}`;
const isAfterDive = (checkpoint: string) => checkpoint.startsWith("after_dive_");
const ordinalOf = (checkpoint: string) => {
  // mutation-ok: departure is only ever compared against dive numbers of 1 or more, so 0 and 1 order the same
  if (checkpoint === "departure") return 0;
  const dive = Number(checkpoint.slice("after_dive_".length));
  return Number.isInteger(dive) && dive >= 1 ? dive : Number.NaN;
};

/**
 * Each day's standing result per subject and checkpoint, from marks oldest first; a `cleared` stands
 * as `cleared`, and one after a dive naming an earlier day's `not_boarded` takes that back too.
 */
export function standingByDay<M extends DayMark>(marks: readonly M[]): Map<number, Map<string, M>> {
  const byDay = new Map<number, Map<string, M>>();
  for (const mark of marks) {
    const key = keyOf(mark.subject, mark.checkpoint);
    // mutation-ok: a Map is always truthy, so ?? and || pick the same side
    const day = byDay.get(mark.day) ?? new Map<string, M>();
    day.set(key, mark);
    byDay.set(mark.day, day);
    // Reaches an earlier day only by naming it (ADR 20260815-an-offline-retraction-names-its-target).
    if (mark.status !== "cleared" || !isAfterDive(mark.checkpoint) || !mark.retracts) continue;
    for (const [earlier, standing] of byDay) {
      // mutation-ok: on the mark's own day the standing entry is the cleared mark itself, which retracts nothing, so >= and > agree
      if (earlier >= mark.day) continue;
      const target = standing.get(key);
      if (target?.status === "not_boarded" && target.id === mark.retracts) standing.set(key, mark);
    }
  }
  return byDay;
}

/**
 * Whether a later day's count settles a "not back aboard": a standing `boarded` after `day` at the
 * dock or at that checkpoint or later. A mark filed after `through` (a fast tablet) settles nothing.
 */
export function seenAfter(
  standing: ReadonlyMap<number, ReadonlyMap<string, DayMark>>,
  subject: string,
  day: number,
  checkpoint: string,
  through = Number.POSITIVE_INFINITY,
): boolean {
  const dive = ordinalOf(checkpoint);
  for (const [later, marks] of standing) {
    if (later <= day || later > through) continue;
    for (const mark of marks.values()) {
      if (mark.subject !== subject || mark.status !== "boarded") continue;
      if (mark.checkpoint === "departure" || ordinalOf(mark.checkpoint) >= dive) return true;
    }
  }
  return false;
}

/**
 * Earlier days' stated missing still open (not settled that day or by {@link seenAfter}), keyed by
 * subject and checkpoint; the newest such day wins.
 */
export function carriedMissing<M extends DayMark>(
  standing: ReadonlyMap<number, ReadonlyMap<string, M>>,
  currentDay: number,
): Map<string, M> {
  const carried = new Map<string, M>();
  for (const mark of stillOpenEarlier(standing, currentDay)) {
    carried.set(keyOf(mark.subject, mark.checkpoint), mark);
  }
  return carried;
}

/** {@link carriedMissing}'s marks, every earlier day's, oldest day first. */
function stillOpenEarlier<M extends DayMark>(
  standing: ReadonlyMap<number, ReadonlyMap<string, M>>,
  currentDay: number,
): M[] {
  const open: M[] = [];
  const days = [...standing.keys()].filter((day) => day < currentDay).sort((a, b) => a - b);
  for (const day of days) {
    const marks = standing.get(day);
    // mutation-ok: the days come from the map's own keys, so a day always has marks; the guard is for the type
    if (!marks) continue;
    for (const mark of marks.values()) {
      if (mark.status !== "not_boarded" || !isAfterDive(mark.checkpoint)) continue;
      const dive = ordinalOf(mark.checkpoint);
      const settledThatDay = [...marks.values()].some(
        (other) =>
          other.subject === mark.subject &&
          other.status === "boarded" &&
          isAfterDive(other.checkpoint) &&
          // mutation-ok: one subject has one standing mark per checkpoint, so an equal dive is the mark itself and is never boarded
          ordinalOf(other.checkpoint) > dive,
      );
      if (
        day >= 0 &&
        !mark.evidenceConflict &&
        (settledThatDay || seenAfter(standing, mark.subject, day, mark.checkpoint, currentDay))
      ) {
        continue;
      }
      open.push(mark);
    }
  }
  return open;
}

/**
 * What a manifest shows now: the current day's standing results, plus an earlier day's still-open
 * missing where today has nothing at that checkpoint. Marks oldest first.
 */
export function manifestRollCallView<M extends DayMark>(
  marks: readonly M[],
  currentDay: number,
): Map<string, M> {
  const standing = standingByDay(marks);
  const view = new Map<string, M>();
  for (const [key, mark] of carriedMissing(standing, currentDay)) view.set(key, mark);
  // A standing `cleared` today hides only what it reached back to.
  // mutation-ok: a Map is always truthy, so ?? and || pick the same side
  for (const [key, mark] of standing.get(currentDay) ?? new Map<string, M>()) {
    const carried = view.get(key);
    if (carried?.status === "not_boarded" && (carried.day < 0 || carried.evidenceConflict))
      continue;
    if (mark.status !== "cleared") view.set(key, mark);
  }
  return view;
}

/** A mark with the time it was taken, as the missing-diver gate reads it. */
export type TimedDayMark = DayMark & { occurredAt: Date };

/**
 * When one person's standing "not back aboard" began, or null when the manifest shows no red row.
 * Gates the missing-diver report, alert and Found. Marks oldest first; the earliest run start wins
 * (an offline copy synced later is the same alarm). A future-day mark may add red, never settle it.
 */
export function notBackAboardSince<M extends TimedDayMark>(
  marks: readonly M[],
  currentDay: number,
): Date | null {
  const standing = standingByDay(marks.filter((mark) => mark.day <= currentDay));
  const red = stillOpenEarlier(standing, currentDay);
  // mutation-ok: today's marks read the same whether or not they are also counted in ahead
  const ahead = standingByDay(marks.filter((mark) => mark.day > currentDay));
  for (const marksOfDay of [standing.get(currentDay), ...ahead.values()]) {
    for (const mark of marksOfDay?.values() ?? []) {
      if (mark.status === "not_boarded" && isAfterDive(mark.checkpoint)) red.push(mark);
    }
  }
  let since: Date | null = null;
  for (const mark of red) {
    const start = runStart(marks, mark);
    // mutation-ok: an equal start sets since to the same instant
    if (!since || start < since) since = start;
  }
  return since;
}

/** The first `not_boarded` of the unbroken run that ends in `mark`, on its day and checkpoint. */
function runStart<M extends TimedDayMark>(marks: readonly M[], mark: M): Date {
  let start = mark.occurredAt;
  // mutation-ok: a standing mark has no newer mark of its own run after it, so starting one step later reaches the same start
  for (let i = marks.indexOf(mark) - 1; i >= 0; i--) {
    const earlier = marks[i];
    if (!earlier || earlier.day !== mark.day) continue;
    if (earlier.subject !== mark.subject || earlier.checkpoint !== mark.checkpoint) continue;
    if (earlier.status !== "not_boarded") break;
    start = earlier.occurredAt;
  }
  return start;
}

/** Back aboard: the last word ({@link lastWord}) is `boarded` and no red row shows. An undo is not "back". */
export function backAboardNow<M extends TimedDayMark>(
  marks: readonly M[],
  currentDay: number,
): boolean {
  return (
    lastWord(marks, currentDay)?.status === "boarded" &&
    notBackAboardSince(marks, currentDay) === null
  );
}

/** The newest mark saying whether the person came back, up to `currentDay`: after a dive, or a later day's dock count. */
function lastWord<M extends DayMark>(marks: readonly M[], currentDay: number): M | undefined {
  let word: M | undefined;
  let afterDiveDay = Number.NEGATIVE_INFINITY;
  for (const mark of marks) {
    if (isAfterDive(mark.checkpoint)) {
      word = mark;
      afterDiveDay = Math.max(afterDiveDay, mark.day);
    } else if (
      afterDiveDay > Number.NEGATIVE_INFINITY &&
      mark.day > afterDiveDay &&
      mark.day <= currentDay
    ) {
      word = mark;
    }
  }
  return word;
}

/**
 * Who is still unaccounted for after a dive on any meeting day ({@link seenAfter}). Dive numbers
 * compare within a day only.
 */
export function unaccountedSubjects(marks: readonly DayMark[]): Set<string> {
  return new Set(
    [...carriedMissing(standingByDay(marks), Number.POSITIVE_INFINITY).values()].map(
      (mark) => mark.subject,
    ),
  );
}
