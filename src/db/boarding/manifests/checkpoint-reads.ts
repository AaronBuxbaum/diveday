import { and, eq, getViewSelectedFields, inArray } from "drizzle-orm";
import {
  effectiveCausalRowsForDb,
  recountApplies,
  rollCallProjectionForDb,
} from "@/db/boarding/roll-call-causal-store";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import { asSeatMark } from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { bookings, includingRemoved, peopleWithRemoved, seatMarks } from "@/db/schema";
import { rollCallCurrentDayIndex, rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { type RollCallCheckpoint, standingResultMeansSailed } from "@/lib/boarding/manifests";
import {
  type DayMark,
  manifestRollCallView,
  unaccountedSubjects,
} from "@/lib/boarding/roll-call-days";

/**
 * The latest per-booking roll-call result at each of a departure's checkpoints,
 * one Map per checkpoint in the order asked — one statement for all of them, not
 * one per checkpoint (a three-dive day was three round trips).
 */
export async function listLatestRollCallsByCheckpoint(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  checkpoints: readonly RollCallCheckpoint[],
) {
  type Latest = {
    state: "boarded" | "not_boarded";
    occurredAt: Date;
    recordedByName: string;
    note: string | null;
    eventId: string;
    fromEarlierDay?: true;
  };
  const byCheckpoint = new Map<RollCallCheckpoint, Map<string, Latest>>(
    checkpoints.map((checkpoint) => [checkpoint, new Map<string, Latest>()]),
  );
  const rows = await db
    .select({
      event: getViewSelectedFields(seatMarks),
      recorder: peopleWithRemoved,
      day: rollCallDayIndex(seatMarks),
      currentDay: rollCallCurrentDayIndex(seatMarks),
    })
    .from(seatMarks)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, seatMarks.recordedByPersonId),
    )
    .where(and(eq(seatMarks.shopId, shopId), eq(seatMarks.tripId, tripId)))
    .orderBy(...newestMarkFirst(seatMarks));
  const effective = (await effectiveCausalRowsForDb(db, rows, { allSubjectEvents: true })).filter(
    ({ event }) => checkpoints.includes(event.checkpoint),
  );
  // The newest result per booking and checkpoint on the meeting day being
  // counted: a course's later day starts empty, except that an
  // earlier day's stated missing diver stays on screen until counted again,
  // and a `cleared` that names it takes an earlier mis-tap back
  // (`manifestRollCallView`). A standing `cleared` reads as awaiting.
  const view = manifestRollCallView(
    effective
      .map((row) => ({
        ...row,
        subject: row.event.bookingId ?? "",
        checkpoint: row.event.checkpoint,
        status: row.event.status,
        evidenceConflict: row.event.evidenceConflict,
        id: row.event.id,
        retracts: row.event.retractsEventId,
      }))
      .reverse(),
    rows[0]?.currentDay ?? 0,
  );
  for (const { event: row, recorder, day, currentDay } of view.values()) {
    const event = asSeatMark(row);
    if (event.status === "cleared") continue;
    byCheckpoint.get(event.checkpoint)?.set(event.bookingId, {
      state: event.status,
      occurredAt: event.occurredAt,
      recordedByName: recorder.fullName,
      note: event.note,
      eventId: event.id,
      // A carried "did not come back" keeps its own day's recorder and time;
      // the row says it came over, so the time does not read as a failed undo.
      ...(day < currentDay ? { fromEarlierDay: true as const } : {}),
    });
  }
  return checkpoints.map((checkpoint) => byCheckpoint.get(checkpoint) ?? new Map<string, Latest>());
}

/**
 * Who is aboard at departure, per trip — **the one reader of that fact.**
 *
 * Two callers ask this question for two different reasons: the counter
 * check-in queue wants the booking ids (is *this* diver aboard?), and Today's
 * departure board wants a head count per boat. They used to answer it with two
 * hand-written copies of the same query, and the copies had already drifted:
 * one applied the cancelled-booking guard, the other did not. Both now derive
 * from here, so "boarded" cannot mean two things in the same app.
 *
 * The rules, in one place:
 *
 * - **Latest event wins, not latest `boarded` event.** A later `cleared` is
 *   staff undoing a mistake, so it drops the diver back out — the same
 *   semantics `listLatestRollCallsByCheckpoint` applies.
 * - **A cancelled booking is nobody.** A seat pulled or refunded after the
 *   count keeps its roll-call row; without the join that stale "boarded" still
 *   counted, while `booked` (upcomingTripsWithCounts) had already dropped it —
 *   so the two totals could coincidentally agree with a real diver still
 *   unboarded. Same guard `recordRollCall` and the manifest's own roster apply.
 *
 * Read-only, and a count/roster question only: nothing here decides manifest
 * completeness, closes a checkpoint, or feeds the roll-call gap taxonomy.
 */
export async function listDepartureBoardedByTrip(
  db: AppDb,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, Set<string>>> {
  const byTrip = new Map<string, Set<string>>();
  for (const [tripId, states] of await listDepartureRollCallByTrip(db, shopId, tripIds)) {
    const aboard = new Set<string>();
    for (const [bookingId, state] of states) if (state === "boarded") aboard.add(bookingId);
    if (aboard.size > 0) byTrip.set(tripId, aboard);
  }
  return byTrip;
}

/**
 * The same read, one step earlier: each booking's **latest departure result**,
 * `boarded` or `not_boarded`, rather than only the set that boarded.
 *
 * Today's departure card needs the losing half too. "3 divers cannot board yet"
 * is a sentence about a gate still standing in front of somebody, and it was
 * being rendered about divers already on the boat and about divers the crew had
 * marked as never leaving the dock. Telling those three states
 * apart needs the result, not the count.
 *
 * `not_boarded` **at departure** means "never left the dock" — benign, and
 * genuinely accounted for. That is the narrow reading `src/features/day/today/today-reader.ts` sets
 * out at `isAccountedForAfterDive`, and it holds only because this query is
 * pinned to `checkpoint = "departure"`. The same status at an after-dive
 * checkpoint means the opposite and must never be read through this function.
 */
export async function listDepartureRollCallByTrip(
  // `DbExecutor`, not `AppDb`: `undoCheckInBooking` asks this question from
  // *inside* its own transaction, where "is this diver already aboard" has to
  // be read on the same connection that holds the booking's `FOR UPDATE` row
  // (ADR 20260907-the-counter-survives-offline). A pure widening — the union
  // already contains `AppDb`, so every existing caller is unaffected.
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, Map<string, "boarded" | "not_boarded">>> {
  const byTrip = new Map<string, Map<string, "boarded" | "not_boarded">>();
  for (const [tripId, marks] of await listStandingDepartureMarksByTrip(db, shopId, tripIds)) {
    byTrip.set(tripId, new Map([...marks].map(([bookingId, mark]) => [bookingId, mark.status])));
  }
  return byTrip;
}

/** A seat's standing departure result: the one `listStandingDepartureMarksByTrip` keeps. */
export type StandingDepartureMark = {
  status: "boarded" | "not_boarded";
  /** What readiness said when the diver was counted aboard; null on `not_boarded`. */
  readinessStatus: string | null;
};

/**
 * **The one reading of each seat's standing departure result**, with what
 * readiness said when it was written. `listDepartureRollCallByTrip` narrows it
 * to the status; the public safety record reads the readiness too, so the two
 * cannot disagree about who was aboard.
 */
export async function listStandingDepartureMarksByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, Map<string, StandingDepartureMark>>> {
  const byTrip = new Map<string, Map<string, StandingDepartureMark>>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      event: getViewSelectedFields(seatMarks),
      day: rollCallDayIndex(seatMarks),
      currentDay: rollCallCurrentDayIndex(seatMarks),
    })
    .from(seatMarks)
    .innerJoin(bookings, and(eq(bookings.id, seatMarks.bookingId), seatNotCancelled))
    .where(and(eq(seatMarks.shopId, shopId), inArray(seatMarks.tripId, [...tripIds])))
    .orderBy(...newestMarkFirst(seatMarks));
  const effective = await effectiveCausalRowsForDb(db, rows, { allSubjectEvents: true });
  // Newest first, so the first row seen per booking is its latest event.
  const seen = new Set<string>();
  for (const row of effective) {
    if (row.day !== row.currentDay || row.event.checkpoint !== "departure") continue;
    const event = asSeatMark(row.event);
    if (seen.has(event.bookingId)) continue;
    seen.add(event.bookingId);
    // A `cleared` row is staff undoing a mistake: the booking has a latest
    // event and it is neither result, so it drops out entirely rather than
    // being remembered as its previous one.
    if (event.status !== "boarded" && event.status !== "not_boarded") continue;
    const marks = byTrip.get(event.tripId) ?? new Map<string, StandingDepartureMark>();
    marks.set(event.bookingId, { status: event.status, readinessStatus: event.readinessStatus });
    byTrip.set(event.tripId, marks);
  }
  return byTrip;
}

/**
 * **Who the crew have counted onto the boat at any checkpoint**, by trip: the
 * bookings whose standing result at the departure checkpoint *or* at any
 * after-dive checkpoint is `boarded`.
 *
 * A diver picked up at the second site, or who rode out on a chase boat, is
 * first recorded `boarded` at `after_dive_1`; their dock result is empty or
 * `not_boarded`. Read from the dock alone, they were never aboard, and Today
 * dropped the "Aboard" row of a diver on a medical hold while they were in the
 * water. This is the one answer to "is this person on the boat" for that row.
 *
 * - **Newest event per checkpoint wins**, and a newest `cleared` drops that
 *   checkpoint out — the same supersession every roll-call reader here applies.
 * - **Only `boarded` counts.** An after-dive `not_boarded` is the missing-diver
 *   row's word, never "aboard"; a dock `not_boarded` is "never left".
 * - **A cancelled booking is nobody**, the guard the departure reader carries.
 *
 * One grouped query for the departures asked about, never one per booking.
 */
export async function listBoardedAtAnyCheckpointByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const byTrip = new Map<string, Set<string>>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      event: getViewSelectedFields(seatMarks),
      day: rollCallDayIndex(seatMarks),
      currentDay: rollCallCurrentDayIndex(seatMarks),
    })
    .from(seatMarks)
    .innerJoin(bookings, and(eq(bookings.id, seatMarks.bookingId), seatNotCancelled))
    .where(and(eq(seatMarks.shopId, shopId), inArray(seatMarks.tripId, [...tripIds])))
    .orderBy(...newestMarkFirst(seatMarks));
  const effective = await effectiveCausalRowsForDb(db, rows, { allSubjectEvents: true });
  // Newest first, so the first row per booking and checkpoint is that
  // checkpoint's standing result.
  const seen = new Set<string>();
  for (const row of effective) {
    if (row.day !== row.currentDay) continue;
    const event = asSeatMark(row.event);
    const key = `${event.bookingId}\u0000${event.checkpoint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (event.status !== "boarded") continue;
    const aboard = byTrip.get(event.tripId) ?? new Set<string>();
    aboard.add(event.bookingId);
    byTrip.set(event.tripId, aboard);
  }
  return byTrip;
}

/**
 * **Every seat the crew have spoken for at an after-dive checkpoint**, by trip.
 *
 * The departure reader above is pinned to the dock on purpose, and its docblock
 * says why: at the dock `not_boarded` means "never left" and is benign. This is
 * the other half of the same evidence, kept as its own function so that neither
 * word can be read through the wrong one. A booking is in the set when the
 * newest result standing at **any** after-dive checkpoint is `boarded` or
 * `not_boarded` — either way, that person was on the boat. A `cleared` newest
 * drops the checkpoint out, the same supersession every reader here applies.
 *
 * **Two callers, and they are why it exists.** `seatSailed` (src/features/bookings/seat-sailed.ts) ranked the dock alone, so the
 * evening said "0 out, 0 back" about a one-diver boat carrying a missing diver:
 * the desk's `no_show` stood, no dock result contradicted it, and the after-dive
 * `not_boarded` the day was raising a top-severity row about was invisible to
 * the count. And the counter's own door (then a Check-in tab of its own) drew
 * "Did not dive?" over exactly those divers, because it fed `noShowGate` the
 * departure-boarded set — the writer refused the tap, so no seat was ever lost,
 * but the app spent two taps inviting the desk to write off the person the crew
 * were looking for.
 *
 * One grouped query for the whole day, never one per boat.
 */
export async function listAfterDiveRollCallByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, Map<string, "boarded" | "missing_after_dive">>> {
  return foldAfterDiveByTrip(await seatRollCallRows(db, shopId, tripIds));
}

export type AfterDiveRow = {
  tripId: string;
  bookingId: string;
  checkpoint: string;
  status: (typeof seatMarks.$inferSelect)["status"];
  /** The meeting day the mark belongs to. */
  day: number;
  id: string;
  /** The event a `cleared` names, or null. */
  retracts: string | null;
};

/**
 * Every diver mark of the trips asked about, the dock's included, newest
 * first, on seats that are not cancelled. The one query behind both
 * `listAfterDiveRollCallByTrip` and `listUnaccountedForByTrip`, so a reader
 * that needs both reads them off the same rows (`readAfterDiveRollCallByTrip`).
 * Only the unaccounted fold reads the dock: a later day's dock count settles
 * an earlier day's "not back".
 */
export async function seatRollCallRows(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<AfterDiveRow[]> {
  return (await seatRollCallProjection(db, shopId, tripIds)).rows;
}

async function seatRollCallProjection(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<{ rows: AfterDiveRow[]; uncertain: Map<string, Set<string>> }> {
  const uncertain = new Map<string, Set<string>>();
  if (tripIds.length === 0) return { rows: [], uncertain };
  const rows = await db
    .select({
      event: getViewSelectedFields(seatMarks),
      day: rollCallDayIndex(seatMarks),
      currentDay: rollCallCurrentDayIndex(seatMarks),
    })
    .from(seatMarks)
    .innerJoin(bookings, and(eq(bookings.id, seatMarks.bookingId), seatNotCancelled))
    .where(and(eq(seatMarks.shopId, shopId), inArray(seatMarks.tripId, [...tripIds])))
    .orderBy(...newestMarkFirst(seatMarks));
  const projection = await rollCallProjectionForDb(db, rows, { allSubjectEvents: true });
  for (const { event, currentDay } of rows) {
    if (
      !event.bookingId ||
      !recountApplies(projection.recount, {
        shopId,
        tripId: event.tripId,
        subjectId: event.bookingId,
        checkpoint: "after_dive_6",
        day: currentDay,
      })
    )
      continue;
    const subjects = uncertain.get(event.tripId) ?? new Set<string>();
    subjects.add(event.bookingId);
    uncertain.set(event.tripId, subjects);
  }
  const effective = projection.rows.map(({ event: raw, day }) => {
    const event = asSeatMark(raw);
    return {
      tripId: event.tripId,
      bookingId: event.bookingId,
      checkpoint: event.checkpoint,
      status: event.status,
      evidenceConflict: event.evidenceConflict,
      day,
      id: event.id,
      retracts: event.retractsEventId,
    };
  });
  return { rows: effective, uncertain };
}

/**
 * Each booking's **standing result at each after-dive checkpoint** of the trips
 * asked about: newest event per booking and checkpoint wins, a newest `cleared`
 * drops that checkpoint out, and a cancelled booking is nobody. Folded off
 * `seatRollCallRows`, the dock's left out.
 */
function foldStandingAfterDive(rows: readonly AfterDiveRow[]) {
  // Newest first, so the first row seen per booking *and* checkpoint is that
  // checkpoint's standing result.
  const seen = new Set<string>();
  const standing: {
    tripId: string;
    bookingId: string;
    checkpoint: string;
    status: "boarded" | "not_boarded";
  }[] = [];
  for (const row of rows) {
    if (row.checkpoint === "departure") continue;
    const key = `${row.bookingId}:${row.checkpoint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!standingResultMeansSailed(row.checkpoint, row.status)) continue;
    if (row.status === "cleared") continue;
    standing.push({
      tripId: row.tripId,
      bookingId: row.bookingId,
      checkpoint: row.checkpoint,
      status: row.status,
    });
  }
  return standing;
}

function foldAfterDiveByTrip(rows: readonly AfterDiveRow[]) {
  const byTrip = new Map<string, Map<string, "boarded" | "missing_after_dive">>();
  // A `boarded` anywhere outranks a `missing_after_dive`, the same precedence
  // `onTheWaterByRollCall` applies: the crew counted this person back onto the
  // boat.
  for (const row of foldStandingAfterDive(rows)) {
    const spoken = byTrip.get(row.tripId) ?? new Map<string, "boarded" | "missing_after_dive">();
    if (row.status === "boarded") spoken.set(row.bookingId, "boarded");
    else if (!spoken.has(row.bookingId)) spoken.set(row.bookingId, "missing_after_dive");
    byTrip.set(row.tripId, spoken);
  }
  return byTrip;
}

export function foldUnaccountedByTrip(rows: readonly AfterDiveRow[]): Map<string, Set<string>> {
  // Per trip and meeting day, oldest first: a later `boarded` settles an earlier "not back".
  const marksByTrip = new Map<string, DayMark[]>();
  for (const row of [...rows].reverse()) {
    const marks = marksByTrip.get(row.tripId) ?? [];
    marks.push({
      subject: row.bookingId,
      checkpoint: row.checkpoint,
      status: row.status,
      day: row.day,
      id: row.id,
      retracts: row.retracts,
    });
    marksByTrip.set(row.tripId, marks);
  }
  const byTrip = new Map<string, Set<string>>();
  for (const [tripId, marks] of marksByTrip) {
    const unaccounted = unaccountedSubjects(marks);
    if (unaccounted.size > 0) byTrip.set(tripId, unaccounted);
  }
  return byTrip;
}

/**
 * **The after-dive results and the seats not back aboard, off one read**. A finished departure's
 * record files a seat by both; read apart, a "not back aboard" tap landing between the two reads
 * could file a missing diver under Sailed for one render.
 */
export async function readAfterDiveRollCallByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<{
  afterDive: Map<string, Map<string, "boarded" | "missing_after_dive">>;
  unaccounted: Map<string, Set<string>>;
  checkpoints: Map<string, Map<string, Map<string, "boarded" | "not_boarded">>>;
  uncertain: Map<string, Set<string>>;
}> {
  const { rows, uncertain } = await seatRollCallProjection(db, shopId, tripIds);
  const checkpoints = new Map<string, Map<string, Map<string, "boarded" | "not_boarded">>>();
  for (const row of foldStandingAfterDive(rows)) {
    const trip = checkpoints.get(row.tripId) ?? new Map();
    const checkpoint = trip.get(row.checkpoint) ?? new Map();
    checkpoint.set(row.bookingId, row.status);
    trip.set(row.checkpoint, checkpoint);
    checkpoints.set(row.tripId, trip);
  }
  return {
    afterDive: foldAfterDiveByTrip(rows),
    unaccounted: foldUnaccountedByTrip(rows),
    checkpoints,
    uncertain,
  };
}
