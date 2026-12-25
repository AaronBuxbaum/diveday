/**
 * The open head counts: which departures may still have somebody in the water, read from roll-call
 * events. One reader for Today, the close-out, the board, the stale-count alert and the recap. Below Today
 * because substrate callers need it.
 */
import { and, asc, desc, eq, getViewSelectedFields, gte, inArray, lte, sql } from "drizzle-orm";
import {
  recountApplies,
  recountKey,
  rollCallProjectionForDb,
} from "@/db/boarding/roll-call-causal-store";
import { oldestMarkFirst } from "@/db/boarding/roll-call-order";
import { asCrewMark, asSeatMark } from "@/db/boarding/roll-call-subject";
import type { AppDb } from "@/db/client";
import { crewMarks, seatMarks } from "@/db/schema";
import { bookings, courses, tripAssignments, tripScheduleDays, trips } from "@/db/schema/index";
import { standingNotMadeDivesOf } from "@/db/trips/dive-not-made";
import { asDayWindows, rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { seatNotCancelled } from "@/db/trips/trips";
import {
  isTurnedAwayOffBoat,
  isTurnedAwaySeat,
  rollCallCheckpoints,
} from "@/lib/boarding/manifests";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { type DayMark, seenAfter, standingByDay } from "@/lib/boarding/roll-call-days";
import type { RollCallGapReason } from "@/lib/boarding/roll-call-gaps";
import {
  inAfterDivePopulation,
  isAccountedForAfterDive,
  type RollCallState,
} from "@/lib/boarding/roll-call-population";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { meetingDayWindows, rollCallDayOf, rollCallDayStarts } from "@/lib/trips/trip-days";
import { hasReturned } from "@/lib/trips/trips";

/** How long an unclosed head count is dock work: through the next morning's shift. */
export const RETURNED_ROLL_CALL_LOOKBACK_MS = 48 * HOUR_MS;

/**
 * How long an after-dive count never closed keeps saying so, one urgency band lower, past dock work:
 * a missing-diver signal that self-clears is not a signal. Dock and no-roll-call gaps do not age this way.
 */
export const ROLL_CALL_RESIDUE_MS = 30 * 24 * HOUR_MS;

/** One trip's unclosed head count, as codes and numbers (`src/i18n/today-labels.ts` picks the words). */
export type OpenRollCall = {
  tripId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  priceCents: number | null;
  reason: RollCallGapReason;
  /** 1-based dive number of the after-dive checkpoint, or 0 at departure or trip-wide. */
  diveNumber: number;
  /** Divers for a diver reason, crew for a crew one, never summed into one row. */
  uncounted: number;
  /** People with no result yet; a missing row's `uncounted` is only those recorded not back aboard. */
  awaiting: number;
  total: number;
  /** From 1; `startsAt`/`endsAt` are that day's window. */
  dayNumber: number;
  underway: boolean;
  stale: boolean;
  /** Optional, so a gap assembled by hand says nothing about it. */
  alertedAt?: Date | null;
  /** H-20261014-stale-roll-call-recipients; optional for the same reason. */
  shoreAlertedAt?: Date | null;
  /**
   * The latest after-dive checkpoint with any standing result, diver or crew, 0 when none. The close-out
   * softens an open count only at this one. Optional, so a hand-built gap softens nothing.
   */
  latestMarkedDive?: number;
  /** The close-out softens an open count only while this is recent. */
  latestMarkAt?: Date | null;
  /**
   * Each person with no result at a started after-dive checkpoint, mapped to the first such dive: by booking
   * for a diver, by person for crew. People recorded not back aboard are named as missing instead.
   */
  notCountedAfterDive?: ReadonlyMap<string, number>;
};

/**
 * `not_boarded` at `departure` means never left the dock; at `after_dive_n` it means did not return, the
 * missing-diver event. So at an after-dive checkpoint a diver is accounted for only if their latest live
 * result there is `boarded`; `carryForwardNotBoarded` is deliberately not asked.
 * The population at risk is who boarded (at departure, or recorded at a later checkpoint): walk-aways
 * never get roll-call rows, and counting them would raise a red row on most trips.
 * Both rules are `src/lib/boarding/roll-call-population.ts`. `onTheWaterByRollCall` reads the same
 * population the other way for the no-show gate: widen one, widen the other.
 */

/**
 * Every trip whose head count is not closed. Looks backwards over `endsAt` on purpose. No row cap: the
 * time window is the bound, and a cap could hide the newest open count; freshest first.
 * Crew are counted by the same rules (ADR 20260803-per-person-crew-roll-call).
 * A trip still underway raises only a checkpoint started and abandoned.
 * Several meeting days are counted day by day (ADR 20261104-roll-call-by-meeting-day): each begun day is its
 * own head count, at most one diver, crew and dock row per day, newest first; `oneRowPerHalf` folds them.
 * `historical` turns both windows off for a past day's page and requires `onlyTripIds`.
 * A dive recorded not made (`src/db/trips/dive-not-made.ts`) closes that dive's count while nobody has a
 * result or log there that day; it is never a result for anybody.
 */
type GapRawEvent = { event: typeof seatMarks.$inferSelect; day: number };

function hasRecountRisk(
  rows: readonly GapRawEvent[],
  recount: ReadonlySet<string>,
  tripId: string,
  subjectId: string,
  day: number,
) {
  return rows.some(
    ({ event, day: eventDay }) =>
      (event.bookingId === subjectId || event.crewPersonId === subjectId) &&
      event.tripId === tripId &&
      eventDay <= day &&
      recount.has(recountKey(event, eventDay)),
  );
}

const gapDiverEvent = ({ event: raw, day }: GapRawEvent) => {
  const event = asSeatMark(raw);
  return {
    tripId: event.tripId,
    subject: event.bookingId,
    checkpoint: event.checkpoint,
    status: event.status,
    day,
    evidenceConflict: event.evidenceConflict,
    occurredAt: event.occurredAt,
    id: event.id,
    retracts: event.retractsEventId,
  };
};

const gapCrewEvent = ({ event: raw, day }: GapRawEvent) => {
  const event = asCrewMark(raw);
  return {
    tripId: event.tripId,
    subject: event.crewPersonId,
    checkpoint: event.checkpoint,
    status: event.status,
    day,
    evidenceConflict: event.evidenceConflict,
    occurredAt: event.occurredAt,
    id: event.id,
    retracts: event.retractsEventId,
  };
};

function readSailed(
  db: AppDb,
  shopId: string,
  now: Date,
  onlyTripIds: readonly string[] | undefined,
  historical: boolean,
) {
  return db
    .select({
      id: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      capacity: trips.capacity,
      priceCents: trips.priceCents,
      isRehearsal: trips.isRehearsal,
      course: {
        title: courses.title,
        priceCents: courses.priceCents,
        eLearningPriceCents: courses.eLearningPriceCents,
      },
      plannedDives: trips.plannedDives,
      alertedAt: trips.rollCallAlertedAt,
      shoreAlertedAt: trips.rollCallShoreAlertedAt,
      // The meeting days in the same statement: the shop home asks twice.
      meetingDays: sql`(
        select json_agg(json_build_object('startsAt', d.starts_at, 'endsAt', d.ends_at))
        from ${tripScheduleDays} d
        where d.trip_id = ${trips.id}
      )`
        .mapWith(asDayWindows)
        .nullable(),
      notMade: standingNotMadeDivesOf(trips),
    })
    .from(trips)
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, trips.shopId)))
    .where(
      and(
        eq(trips.shopId, shopId),
        // A cancelled trip never sailed.
        eq(trips.status, "scheduled"),
        lte(trips.startsAt, now),
        ...(historical ? [] : [gte(trips.endsAt, new Date(now.getTime() - ROLL_CALL_RESIDUE_MS))]),
        ...(onlyTripIds ? [inArray(trips.id, [...onlyTripIds])] : []),
      ),
    )
    .orderBy(desc(trips.endsAt), asc(trips.title), asc(trips.id));
}

function readRosterAndMarks(db: AppDb, shopId: string, tripIds: readonly string[]) {
  return Promise.all([
    db
      .select({
        tripId: bookings.tripId,
        bookingId: bookings.id,
        status: bookings.status,
        turnedAwayAt: bookings.turnedAwayAt,
      })
      .from(bookings)
      .where(and(eq(bookings.shopId, shopId), inArray(bookings.tripId, tripIds), seatNotCancelled)),
    db
      .select({
        event: getViewSelectedFields(seatMarks),
        day: rollCallDayIndex(seatMarks),
      })
      .from(seatMarks)
      // A booking cancelled after sailing keeps its rows; they must not answer for the roster.
      .innerJoin(bookings, and(eq(bookings.id, seatMarks.bookingId), seatNotCancelled))
      .where(and(eq(seatMarks.shopId, shopId), inArray(seatMarks.tripId, tripIds)))
      // `seq` last: `created_at` is transaction time, so a batched write would leave the order arbitrary.
      .orderBy(...oldestMarkFirst(seatMarks)),
    db
      .select({
        event: getViewSelectedFields(crewMarks),
        day: rollCallDayIndex(crewMarks),
      })
      .from(crewMarks)
      // A person taken off the crew keeps their rows; they must not answer for the crew list.
      .innerJoin(
        tripAssignments,
        and(
          eq(tripAssignments.tripId, crewMarks.tripId),
          eq(tripAssignments.personId, crewMarks.crewPersonId),
        ),
      )
      .where(and(eq(crewMarks.shopId, shopId), inArray(crewMarks.tripId, tripIds)))
      .orderBy(...oldestMarkFirst(crewMarks)),
  ]);
}

export async function listRollCallGaps(
  db: AppDb,
  shopId: string,
  now: Date = nowDate(),
  onlyTripIds?: readonly string[],
  options: { historical?: boolean } = {},
): Promise<OpenRollCall[]> {
  if (onlyTripIds?.length === 0) return [];
  const historical = options.historical === true;
  if (historical && !onlyTripIds) return [];
  const sailed = await readSailed(db, shopId, now, onlyTripIds, historical);
  if (sailed.length === 0) return [];
  const tripIds = sailed.map((trip) => trip.id);

  const [roster, rawEvents, rawCrewEvents] = await readRosterAndMarks(db, shopId, tripIds);
  const notMade = notMadeStanding(sailed, [...rawEvents, ...rawCrewEvents]);
  const projection = await rollCallProjectionForDb(db, rawEvents, { allSubjectEvents: true });
  const diverEvents = projection.rows.map(gapDiverEvent);
  const crewProjection = await rollCallProjectionForDb(db, rawCrewEvents, {
    allSubjectEvents: true,
  });
  const crewEvents = crewProjection.rows.map(gapCrewEvent);

  // Off the boat at any checkpoint nobody at the boat recorded them at (`isTurnedAwayOffBoat`).
  const turnedAwayIds = new Set(
    roster.filter((row) => isTurnedAwaySeat(row)).map((row) => row.bookingId),
  );
  const rosterByTrip = Map.groupBy(roster, (row) => row.tripId);
  const diverMarksByTrip = Map.groupBy(diverEvents, (event) => event.tripId);

  // The crew roster is whoever has a result: a shop that never taps crew roll call raises no crew rows.
  const crewMarksByTrip = Map.groupBy(crewEvents, (event) => event.tripId);
  const crewByTrip = Map.groupBy(
    [
      ...rawCrewEvents
        .filter(({ event, day }) => crewProjection.recount.has(recountKey(event, day)))
        .map(({ event }) => asCrewMark(event)),
      ...crewProjection.rows.map(({ event }) => asCrewMark(event)),
    ],
    (mark) => mark.tripId,
  );

  const gaps: OpenRollCall[] = [];
  for (const trip of sailed) {
    const bookingIds = (rosterByTrip.get(trip.id) ?? []).map((row) => row.bookingId);
    const crewIds = [...new Set((crewByTrip.get(trip.id) ?? []).map((mark) => mark.crewPersonId))];
    // An empty boat has nobody to count, but a crew member recorded not back aboard still does.
    if (bookingIds.length === 0 && crewIds.length === 0) continue;
    const checkpoints = rollCallCheckpoints(trip.plannedDives);
    // Checkpoints are keyed per booking, not per day, so each result is filed by meeting day.
    const days = meetingDayWindows(trip, trip.meetingDays ?? []);
    const countingDay = rollCallDayOf(rollCallDayStarts(days), now);
    // Folded by `standingByDay`: the newest word per person, checkpoint and day stands, and a later day's
    // `cleared` naming an earlier "not back" takes it back.
    const diverStanding = standingByDay(diverMarksByTrip.get(trip.id) ?? []);
    const crewStanding = standingByDay(crewMarksByTrip.get(trip.id) ?? []);
    const standings = [diverStanding, crewStanding];
    const onTrip = { shopId, tripId: trip.id, checkpoints, standings };
    const diversOn = halfReader({
      ...onTrip,
      standing: diverStanding,
      raw: rawEvents,
      recount: projection.recount,
      recountSubject: (bookingId) => bookingId,
    });
    const crewOn = halfReader({
      ...onTrip,
      standing: crewStanding,
      raw: rawCrewEvents,
      recount: crewProjection.recount,
      recountSubject: (personId) => `crew:${personId}`,
    });

    // Every begun meeting day, newest first; a day older than the residue window is history.
    const begun = days
      .map((window, index) => ({ window, index }))
      .filter(
        ({ window, index }) =>
          (window.startsAt.getTime() <= now.getTime() ||
            (index <= countingDay && standings.some((standing) => standing.has(index)))) &&
          (historical || window.endsAt.getTime() >= now.getTime() - ROLL_CALL_RESIDUE_MS),
      )
      .reverse();
    // One head count per meeting day, so an old "not back" never takes a later day's place.
    for (const { window, index: day } of begun) {
      const found = dayGaps({
        trip,
        window,
        dayNumber: day + 1,
        now,
        historical,
        checkpoints,
        turnedAwayIds,
        notMade: (dive) => notMade(trip.id, day, dive),
        divers: { ids: bookingIds, ...diversOn(day) },
        crew: { ids: crewIds, ...crewOn(day) },
        latestEventAt: (checkpoint) => latestEventAt(standings, day, checkpoint),
      });
      for (const row of [found.diver, found.crew, found.dock]) if (row) gaps.push(row);
    }
  }
  return gaps;
}

function latestEventAt(standings: readonly GapStanding[], day: number, checkpoint: string) {
  const [latest = null] = standings
    .flatMap((standing) => [...(standing.get(day)?.values() ?? [])])
    .filter((mark) => mark.checkpoint === checkpoint && mark.status !== "cleared")
    .map((mark) => mark.occurredAt)
    .sort((one, other) => other.getTime() - one.getTime());
  return latest;
}

type GapMark = DayMark & { occurredAt: Date };
type GapStanding = ReadonlyMap<number, ReadonlyMap<string, GapMark>>;

/** One half of a day's head count, divers or crew, as the count reads it. */
type HalfReading = {
  states: (subject: string) => RollCallState[];
  atRisk: (subject: string) => boolean;
  isProtected: (subject: string, checkpoint: RollCallCheckpoint) => boolean;
  seenLater: (subject: string, checkpoint: string) => boolean;
};

// A latest `cleared` is an undo: the person reads as awaiting again and must re-alarm.
function stateOf(mark: GapMark | undefined): RollCallState {
  return !mark ||
    mark.status === "cleared" ||
    (mark.checkpoint === "departure" && mark.evidenceConflict)
    ? undefined
    : mark.status;
}

function halfReader(input: {
  shopId: string;
  tripId: string;
  checkpoints: readonly RollCallCheckpoint[];
  standings: readonly GapStanding[];
  standing: GapStanding;
  raw: readonly GapRawEvent[];
  recount: ReadonlySet<string>;
  recountSubject: (subject: string) => string;
}): (day: number) => HalfReading {
  const { shopId, tripId, checkpoints, standing, recount } = input;
  const unknownDay = standing.get(-1);
  return (day) => {
    const first = firstCheckpointOf(day, checkpoints, input.standings);
    const mustRecount = (subject: string, checkpoint: RollCallCheckpoint) =>
      recountApplies(recount, {
        shopId,
        tripId,
        day,
        subjectId: input.recountSubject(subject),
        checkpoint,
      });
    return {
      states: (subject) =>
        checkpoints.map((checkpoint, index) => {
          if (mustRecount(subject, checkpoint)) return undefined;
          const key = `${subject}\u0000${checkpoint}`;
          if (index > 0 && unknownDay?.get(key)?.status === "not_boarded") return "not_boarded";
          if (index >= first) return stateOf(standing.get(day)?.get(key));
          for (let earlier = day - 1; earlier >= 0; earlier--) {
            const mark = standing.get(earlier)?.get(key);
            if (mark) return stateOf(mark);
          }
          return undefined;
        }),
      atRisk: (subject) =>
        hasRecountRisk(input.raw, recount, tripId, subject, day) ||
        [...(unknownDay?.values() ?? [])].some(
          (mark) => mark.subject === subject && mark.status !== "cleared",
        ),
      isProtected: (subject, checkpoint) => {
        const key = `${subject}\u0000${checkpoint}`;
        return (
          mustRecount(subject, checkpoint) ||
          standing.get(day)?.get(key)?.evidenceConflict === true ||
          unknownDay?.get(key)?.status === "not_boarded"
        );
      },
      // Somebody counted on a later day is not lost from an earlier one (`seenAfter`).
      seenLater: (subject, checkpoint) => seenAfter(standing, subject, day, checkpoint),
    };
  };
}

/**
 * Dives numbered across the run: a later day whose first result is at a later checkpoint carries on the
 * earlier days' numbering. A `cleared` never says where a day's count began.
 */
function firstCheckpointOf(
  day: number,
  checkpoints: readonly RollCallCheckpoint[],
  standings: readonly GapStanding[],
): number {
  const counted = new Set(
    standings
      .flatMap((standing) => [...(standing.get(day)?.values() ?? [])])
      .filter((mark) => mark.status !== "cleared")
      .map((mark) => mark.checkpoint),
  );
  return Math.max(
    0,
    checkpoints.findIndex((checkpoint) => counted.has(checkpoint)),
  );
}

/** Recorded for that meeting day, with nobody's result at that checkpoint; a count begun there outranks it. */
function notMadeStanding(
  sailed: readonly { id: string; notMade: readonly { day: number; dive: number }[] | null }[],
  events: readonly GapRawEvent[],
) {
  const recorded = new Set(
    sailed.flatMap((trip) =>
      (trip.notMade ?? []).map(({ day, dive }) => `${trip.id}\u0000${day}\u0000${dive}`),
    ),
  );
  const countBegun = new Set(
    events.map(({ event, day }) => `${event.tripId}\u0000${day}\u0000${event.checkpoint}`),
  );
  return (tripId: string, day: number, dive: number) =>
    recorded.has(`${tripId}\u0000${day}\u0000${dive}`) &&
    ![day, -1].some((on) => countBegun.has(`${tripId}\u0000${on}\u0000after_dive_${dive}`));
}

/**
 * One row per half per departure, for a reader drawn per departure: a stated missing person on any day
 * first, then the newest day's open count and dock row.
 */
export function oneRowPerHalf<G extends Pick<OpenRollCall, "tripId" | "reason" | "dayNumber">>(
  gaps: readonly G[],
): G[] {
  const half = (reason: G["reason"]) =>
    reason === "missing_diver" || reason === "after_dive_uncounted"
      ? "diver"
      : reason === "missing_crew" || reason === "crew_uncounted"
        ? "crew"
        : "dock";
  const missing = (row: G) => row.reason === "missing_diver" || row.reason === "missing_crew";
  const outranks = (row: G, other: G) =>
    missing(row) === missing(other) ? row.dayNumber > other.dayNumber : missing(row);
  return gaps.filter(
    (gap) =>
      !gaps.some(
        (other) =>
          other.tripId === gap.tripId &&
          half(other.reason) === half(gap.reason) &&
          outranks(other, gap),
      ),
  );
}

/** What one after-dive checkpoint's count came to, for divers or for crew. */
type DiveTally = {
  dive: number;
  checkpoint: RollCallCheckpoint;
  population: number;
  recorded: boolean;
  unaccounted: number;
  notBackAboard: number;
};

type HalfCount = {
  anyEvent: boolean;
  dives: DiveTally[];
  /** By subject, the dives they have no result after. */
  awaitingAt: Map<string, number[]>;
};

function countAfterDives(
  half: HalfReading & { ids: readonly string[] },
  checkpoints: readonly RollCallCheckpoint[],
  options: { missingIsNotAlsoAwaited: boolean },
): HalfCount {
  // Index 0 is `departure`; an after-dive index is its dive number.
  const dives = [...checkpoints.entries()].slice(1).map(([dive, checkpoint]) => ({
    dive,
    checkpoint,
    population: 0,
    recorded: false,
    unaccounted: 0,
    notBackAboard: 0,
  }));
  const awaitingAt = new Map<string, number[]>();
  let anyEvent = false;
  for (const subject of half.ids) {
    const states = half.states(subject);
    if (states.some((state) => state !== undefined)) anyEvent = true;
    if (!inAfterDivePopulation(states) && !half.atRisk(subject)) continue;
    const backLater = (dive: number) => states.slice(dive + 1).includes("boarded");
    const awaited: number[] = [];
    let missing = false;
    for (const tally of dives) {
      const { dive, checkpoint } = tally;
      const state = states[dive];
      const protectedMissing = half.isProtected(subject, checkpoint);
      tally.population += 1;
      if (state !== undefined || protectedMissing) tally.recorded = true;
      // The latest checkpoint speaks: "not back" after dive 1 is settled by "back aboard" after a later dive.
      const stillMissing = state === "not_boarded" && (protectedMissing || !backLater(dive));
      if (stillMissing) missing = true;
      if (isAccountedForAfterDive(state)) continue;
      if (!protectedMissing && half.seenLater(subject, checkpoint)) continue;
      if (state === "not_boarded" && !stillMissing) continue;
      tally.unaccounted += 1;
      if (stillMissing) tally.notBackAboard += 1;
      else if (protectedMissing || !backLater(dive)) awaited.push(dive);
    }
    if (!missing || !options.missingIsNotAlsoAwaited) awaitingAt.set(subject, awaited);
  }
  return { anyEvent, dives, awaitingAt };
}

/**
 * One meeting day's head count: at most one diver row (a stated missing diver on any dive, else the
 * earliest open dive), one crew row by the same rule, and one dock row.
 */
function dayGaps(input: {
  trip: {
    id: string;
    title: string;
    capacity: number;
    isRehearsal: boolean;
    priceCents: number | null;
    course: Parameters<typeof perDiverBookingPriceCents>[1];
    alertedAt: Date | null;
    shoreAlertedAt: Date | null;
  };
  window: { startsAt: Date; endsAt: Date };
  dayNumber: number;
  now: Date;
  historical: boolean;
  checkpoints: readonly RollCallCheckpoint[];
  turnedAwayIds: ReadonlySet<string>;
  notMade: (dive: number) => boolean;
  divers: HalfReading & { ids: readonly string[] };
  crew: HalfReading & { ids: readonly string[] };
  latestEventAt: (checkpoint: string) => Date | null;
}): { diver?: OpenRollCall; crew?: OpenRollCall; dock?: OpenRollCall } {
  const { trip, window, now, historical, checkpoints } = input;
  const home = hasReturned(window.endsAt, now);
  const stale =
    !historical && home && window.endsAt.getTime() < now.getTime() - RETURNED_ROLL_CALL_LOOKBACK_MS;

  const divers = countAfterDives(input.divers, checkpoints, { missingIsNotAlsoAwaited: false });
  const crew = countAfterDives(input.crew, checkpoints, { missingIsNotAlsoAwaited: true });

  const started = [...divers.dives, ...crew.dives].filter((tally) => tally.recorded);
  const startedDives = new Set(started.map((tally) => tally.dive));
  const latestMarkedDive = Math.max(0, ...startedDives);
  const latestMarked = started.find((tally) => tally.dive === latestMarkedDive);

  // An alert sent before this day ended was about an earlier day.
  const sinceDay = (at: Date | null) => (at && at >= window.endsAt ? at : null);
  const base = {
    tripId: trip.id,
    title: trip.title,
    startsAt: window.startsAt,
    endsAt: window.endsAt,
    dayNumber: input.dayNumber,
    capacity: trip.capacity,
    priceCents: trip.isRehearsal ? null : perDiverBookingPriceCents(trip, trip.course),
    underway: !home,
    stale,
    alertedAt: sinceDay(trip.alertedAt),
    shoreAlertedAt: sinceDay(trip.shoreAlertedAt),
    latestMarkedDive,
    // Tells a count being taken from one left half done.
    latestMarkAt: latestMarked ? input.latestEventAt(latestMarked.checkpoint) : null,
  };

  const openRow = (
    count: HalfCount,
    reasons: { missing: RollCallGapReason; open: RollCallGapReason },
  ): OpenRollCall | undefined => {
    // A stated missing person outranks every other gap, so they are searched for across all dives first.
    const missing = count.dives.find((tally) => tally.notBackAboard > 0);
    const open = count.dives.find(
      (tally) => tally.unaccounted > 0 && (home || tally.recorded) && !input.notMade(tally.dive),
    );
    const at = missing ? missing : open;
    if (!at) return undefined;
    const notCountedAfterDive = new Map<string, number>();
    for (const [subject, dives] of count.awaitingAt) {
      const first = dives.find((dive) => startedDives.has(dive));
      if (first !== undefined) notCountedAfterDive.set(subject, first);
    }
    return {
      ...base,
      reason: missing ? reasons.missing : reasons.open,
      diveNumber: at.dive,
      uncounted: missing ? at.notBackAboard : at.unaccounted,
      awaiting: at.unaccounted - at.notBackAboard,
      total: at.population,
      notCountedAfterDive,
    };
  };

  return {
    diver: openRow(divers, { missing: "missing_diver", open: "after_dive_uncounted" }),
    // Beside the diver row, never instead: a boat can be missing a diver and a divemaster at once.
    crew: openRow(crew, { missing: "missing_crew", open: "crew_uncounted" }),
    dock: dockRow(input, base, divers.anyEvent || crew.anyEvent),
  };
}

/** The dock count: never while the boat is out, never as residue, divers only. */
function dockRow(
  input: Pick<Parameters<typeof dayGaps>[0], "divers" | "turnedAwayIds">,
  base: Omit<OpenRollCall, "reason" | "diveNumber" | "uncounted" | "awaiting" | "total">,
  anyEvent: boolean,
): OpenRollCall | undefined {
  if (base.underway || base.stale) return undefined;
  const atDock = input.divers.ids
    .map((bookingId) => ({
      turnedAway: input.turnedAwayIds.has(bookingId),
      rollCall: input.divers.states(bookingId)[0],
    }))
    .filter((seat) => !isTurnedAwayOffBoat(seat));
  const uncounted = atDock.filter((seat) => seat.rollCall === undefined).length;
  if (uncounted === 0) return undefined;
  return {
    ...base,
    // A crew-only head count is still a roll call.
    reason: anyEvent ? "departure_uncounted" : "no_roll_call",
    diveNumber: 0,
    uncounted,
    awaiting: uncounted,
    total: atDock.length,
  };
}

/**
 * The departures Today raises a missing-person row on, from `listRollCallGaps` itself, so the recap reads
 * the alarm rather than a second opinion.
 */
export async function tripsWithSomebodyMissing(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
  now: Date = nowDate(),
): Promise<Set<string>> {
  const gaps = await listRollCallGaps(db, shopId, now, tripIds);
  return new Set(
    gaps
      .filter((gap) => gap.reason === "missing_diver" || gap.reason === "missing_crew")
      .map((gap) => gap.tripId),
  );
}

/** The after-dive subset, for the schedule board's per-trip badge; residue rows are Today's job. */
export async function openAfterDiveRollCalls(
  db: AppDb,
  shopId: string,
  now: Date = nowDate(),
): Promise<OpenRollCall[]> {
  const gaps = await listRollCallGaps(db, shopId, now);
  return gaps.filter((gap) => gap.diveNumber >= 1 && !gap.stale);
}
