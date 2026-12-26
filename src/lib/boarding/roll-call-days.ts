/**
 * Roll-call results read day by day (ADR 20261104-roll-call-by-meeting-day); every reader folds here.
 * - Missing stays missing until counted again ({@link seenAfter}, {@link carriedMissing}).
 * - An undo reaches back only to the earlier-day `not_boarded` it names (`retracts`); any other
 *   `cleared` takes back its own day's mark.
 */

import type { RollCallEventStatus } from "@/lib/boarding/roll-call";

export type RollCallStatus = RollCallEventStatus;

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
  const dive = Number(checkpoint.slice("after_dive_".length));
  return Number.isInteger(dive) && dive >= 1 ? dive : Number.NaN;
};

type Standing<M> = M & { status: "boarded" | "not_boarded" };
type Missing<M> = M & { status: "not_boarded" };
const STANDS: Record<RollCallStatus, boolean> = {
  boarded: true,
  not_boarded: true,
  cleared: false,
};
const stillStands = <M extends DayMark>(mark: M): mark is Standing<M> => STANDS[mark.status];
const saysNotBack = <M extends DayMark>(mark: M): mark is Missing<M> =>
  mark.status === "not_boarded" && isAfterDive(mark.checkpoint);

/**
 * Each day's standing result per subject and checkpoint, from marks oldest first; a `cleared` stands
 * as `cleared`, and one after a dive naming an earlier day's `not_boarded` takes that back too.
 */
export function standingByDay<M extends DayMark>(marks: readonly M[]): Map<number, Map<string, M>> {
  const byDay = new Map<number, Map<string, M>>();
  for (const mark of marks) {
    const key = keyOf(mark.subject, mark.checkpoint);
    if (!byDay.has(mark.day)) byDay.set(mark.day, new Map());
    for (const [day, standing] of byDay) {
      if (day > mark.day) continue;
      if (day === mark.day || takesBack(mark, standing.get(key))) standing.set(key, mark);
    }
  }
  return byDay;
}

/** Reaches an earlier day only by naming its mark (ADR 20260815-an-offline-retraction-names-its-target). */
function takesBack(mark: DayMark, target: DayMark | undefined): boolean {
  return (
    mark.status === "cleared" &&
    isAfterDive(mark.checkpoint) &&
    Boolean(mark.retracts) &&
    target?.status === "not_boarded" &&
    target.id === mark.retracts
  );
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
  return countedAgain(standing, { subject, day, checkpoint }, day + 1, through);
}

function countedAgain(
  standing: ReadonlyMap<number, ReadonlyMap<string, DayMark>>,
  missed: Pick<DayMark, "subject" | "day" | "checkpoint">,
  from: number,
  through: number,
): boolean {
  return [...standing].some(
    ([day, marks]) =>
      day >= from &&
      day <= through &&
      [...marks.values()].some(
        (mark) =>
          mark.subject === missed.subject &&
          mark.status === "boarded" &&
          (isAfterDive(mark.checkpoint)
            ? missed.checkpoint === "departure" ||
              ordinalOf(mark.checkpoint) >= ordinalOf(missed.checkpoint)
            : day > missed.day),
      ),
  );
}

/**
 * Earlier days' stated missing still open (not settled that day or by {@link seenAfter}), keyed by
 * subject and checkpoint; the newest such day wins.
 */
export function carriedMissing<M extends DayMark>(
  standing: ReadonlyMap<number, ReadonlyMap<string, M>>,
  currentDay: number,
): Map<string, Missing<M>> {
  const carried = new Map<string, Missing<M>>();
  for (const mark of stillOpenEarlier(standing, currentDay)) {
    carried.set(keyOf(mark.subject, mark.checkpoint), mark);
  }
  return carried;
}

/** {@link carriedMissing}'s marks, every earlier day's, oldest day first. */
function stillOpenEarlier<M extends DayMark>(
  standing: ReadonlyMap<number, ReadonlyMap<string, M>>,
  currentDay: number,
): Missing<M>[] {
  const earlier = [...standing].filter(([day]) => day < currentDay).sort(([a], [b]) => a - b);
  return earlier.flatMap(([day, marks]) =>
    [...marks.values()]
      .filter(saysNotBack<M>)
      .filter(
        (mark) =>
          day < 0 || mark.evidenceConflict || !countedAgain(standing, mark, day, currentDay),
      ),
  );
}

/**
 * What a manifest shows now: the current day's standing results, plus an earlier day's still-open
 * missing where today has nothing at that checkpoint. Marks oldest first.
 */
export function manifestRollCallView<M extends DayMark>(
  marks: readonly M[],
  currentDay: number,
): Map<string, Standing<M>> {
  const standing = standingByDay(marks);
  const view = new Map<string, Standing<M>>(carriedMissing(standing, currentDay));
  // A standing `cleared` today hides only what it reached back to.
  for (const [key, mark] of standing.get(currentDay) ?? []) {
    const carried = view.get(key);
    if (carried && (carried.day < 0 || carried.evidenceConflict)) continue;
    if (stillStands(mark)) view.set(key, mark);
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
  const upToNow = marks.filter((mark) => mark.day <= currentDay);
  const standing = standingByDay(upToNow);
  const ahead = standingByDay(marks.filter((mark) => !upToNow.includes(mark)));
  const red = [
    ...stillOpenEarlier(standing, currentDay),
    ...[standing.get(currentDay), ...ahead.values()].flatMap((marksOfDay) =>
      [...(marksOfDay?.values() ?? [])].filter(saysNotBack<M>),
    ),
  ];
  const starts = red.map((mark) => runStart(marks, mark).getTime());
  return starts.length > 0 ? new Date(Math.min(...starts)) : null;
}

/** The first `not_boarded` of the unbroken run that ends in the standing `mark`, on its day and checkpoint. */
function runStart<M extends TimedDayMark>(marks: readonly M[], mark: M): Date {
  let start = mark.occurredAt;
  for (const earlier of marks.toReversed()) {
    if (earlier.day !== mark.day) continue;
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
