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
import { rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { seatNotCancelled } from "@/db/trips/trips";
import {
  isTurnedAwayOffBoat,
  isTurnedAwaySeat,
  rollCallCheckpoints,
} from "@/lib/boarding/manifests";
import { type DayMark, seenAfter, standingByDay } from "@/lib/boarding/roll-call-days";
import type { RollCallGapReason } from "@/lib/boarding/roll-call-gaps";
import {
  inAfterDivePopulation,
  isAccountedForAfterDive,
} from "@/lib/boarding/roll-call-population";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { meetingDayWindows, rollCallDayStarts } from "@/lib/trips/trip-days";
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
  /** The trip's non-cancelled booking count: the board's "booked" figure is a fact about the trip. */
  rosterSize: number;
  /** From 1; `startsAt`/`endsAt` are that day's window. */
  dayNumber?: number;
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
    bookingId: event.bookingId,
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
    personId: event.crewPersonId,
    checkpoint: event.checkpoint,
    status: event.status,
    day,
    evidenceConflict: event.evidenceConflict,
    occurredAt: event.occurredAt,
    id: event.id,
    retracts: event.retractsEventId,
  };
};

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
  const sailed = await db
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
      meetingDays: sql<{ startsAt: string; endsAt: string }[] | null>`(
        select json_agg(json_build_object('startsAt', d.starts_at, 'endsAt', d.ends_at))
        from ${tripScheduleDays} d
        where d.trip_id = ${trips.id}
      )`,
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
  if (sailed.length === 0) return [];
  const tripIds = sailed.map((trip) => trip.id);

  const [roster, rawEvents, rawCrewEvents] = await Promise.all([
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
  const notMade = notMadeStanding(sailed, [...rawEvents, ...rawCrewEvents]);
  const projection = await rollCallProjectionForDb(db, rawEvents, { allSubjectEvents: true });
  const events = projection.rows.map(gapDiverEvent);
  const crewProjection = await rollCallProjectionForDb(db, rawCrewEvents, {
    allSubjectEvents: true,
  });
  const crewEvents = crewProjection.rows.map(gapCrewEvent);

  // Off the boat at any checkpoint nobody at the boat recorded them at (`isTurnedAwayOffBoat`).
  const turnedAwayIds = new Set(
    roster.filter((row) => isTurnedAwaySeat(row)).map((row) => row.bookingId),
  );
  const rosterByTrip = new Map<string, string[]>();
  for (const row of roster) {
    const list = rosterByTrip.get(row.tripId) ?? [];
    list.push(row.bookingId);
    rosterByTrip.set(row.tripId, list);
  }

  // Checkpoints are keyed per booking, not per day, so each result is filed by meeting day.
  const daysByTrip = new Map(
    sailed.map(
      (trip) =>
        [
          trip.id,
          meetingDayWindows(
            trip,
            (trip.meetingDays ?? []).map((day) => ({
              startsAt: new Date(day.startsAt),
              endsAt: new Date(day.endsAt),
            })),
          ),
        ] as const,
    ),
  );
  const dayStartsByTrip = new Map(
    [...daysByTrip].map(([tripId, days]) => [tripId, rollCallDayStarts(days)] as const),
  );
  const tripOfBooking = new Map(roster.map((row) => [row.bookingId, row.tripId] as const));

  // Folded by `standingByDay`: the newest word per person, checkpoint and day stands, and a later day's
  // `cleared` naming an earlier "not back" takes it back.
  type DiverMark = (typeof events)[number] & DayMark;
  type CrewMark = (typeof crewEvents)[number] & DayMark;
  const diverMarksByTrip = new Map<string, DiverMark[]>();
  for (const event of events) {
    const tripId = tripOfBooking.get(event.bookingId);
    if (!tripId) continue;
    const marks = diverMarksByTrip.get(tripId) ?? [];
    marks.push({ ...event, subject: event.bookingId, day: event.day });
    diverMarksByTrip.set(tripId, marks);
  }

  // The crew roster is whoever has a result: a shop that never taps crew roll call raises no crew rows.
  const crewByTripId = new Map<string, Set<string>>();
  const crewMarksByTrip = new Map<string, CrewMark[]>();
  for (const { event, day } of rawCrewEvents) {
    if (!event.crewPersonId || !crewProjection.recount.has(recountKey(event, day))) continue;
    const people = crewByTripId.get(event.tripId) ?? new Set<string>();
    people.add(event.crewPersonId);
    crewByTripId.set(event.tripId, people);
  }
  for (const event of crewEvents) {
    const marks = crewMarksByTrip.get(event.tripId) ?? [];
    marks.push({ ...event, subject: event.personId, day: event.day });
    crewMarksByTrip.set(event.tripId, marks);
    const people = crewByTripId.get(event.tripId) ?? new Set<string>();
    people.add(event.personId);
    crewByTripId.set(event.tripId, people);
  }

  const gaps: OpenRollCall[] = [];
  for (const trip of sailed) {
    const bookingIds = rosterByTrip.get(trip.id) ?? [];
    const crewIds = [...(crewByTripId.get(trip.id) ?? [])];
    // An empty boat has nobody to count, but a crew member recorded not back aboard still does.
    if (bookingIds.length === 0 && crewIds.length === 0) continue;
    const checkpoints = rollCallCheckpoints(trip.plannedDives);
    const checkpointNames: readonly string[] = checkpoints;
    const days = daysByTrip.get(trip.id) ?? [];
    const dayStarts = dayStartsByTrip.get(trip.id) ?? [];
    const diverStanding = standingByDay(diverMarksByTrip.get(trip.id) ?? []);
    const crewStanding = standingByDay(crewMarksByTrip.get(trip.id) ?? []);
    const stateOf = (
      event:
        | {
            status: "boarded" | "not_boarded" | "cleared";
            checkpoint?: string;
            evidenceConflict?: boolean;
          }
        | undefined,
    ): "boarded" | "not_boarded" | undefined =>
      // A latest `cleared` is an undo: the person reads as awaiting again and must re-alarm.
      !event ||
      event.status === "cleared" ||
      (event.checkpoint === "departure" && event.evidenceConflict)
        ? undefined
        : event.status;
    // Dives numbered across the run: a later day whose first result is at a later checkpoint carries on the
    // earlier days' numbering. A `cleared` never says where a day's count began.
    const firstCheckpointOf = (day: number) => {
      if (day === 0) return 0;
      let first = Number.POSITIVE_INFINITY;
      for (const standing of [diverStanding.get(day), crewStanding.get(day)]) {
        for (const mark of standing?.values() ?? []) {
          if (mark.status === "cleared") continue;
          const index = checkpointNames.indexOf(mark.checkpoint);
          if (index >= 0 && index < first) first = index;
        }
      }
      return Number.isFinite(first) ? first : 0;
    };
    const statesOf =
      (standing: typeof diverStanding | typeof crewStanding) => (day: number, subject: string) => {
        const first = firstCheckpointOf(day);
        return checkpoints.map((checkpoint, index) => {
          const key = `${subject}\u0000${checkpoint}`;
          const unknown = standing.get(-1)?.get(key);
          if (index > 0 && unknown?.status === "not_boarded") return "not_boarded";
          if (index >= first) return stateOf(standing.get(day)?.get(key));
          for (let earlier = day - 1; earlier >= 0; earlier--) {
            const mark = standing.get(earlier)?.get(key);
            if (mark) return stateOf(mark);
          }
          return undefined;
        });
      };
    const diverStates = statesOf(diverStanding);
    const crewStates = statesOf(crewStanding);

    // Every begun meeting day, newest first; a day older than the residue window is history.
    const begun = days
      .map((window, index) => ({ window, index }))
      .filter(
        ({ window, index }) =>
          (window.startsAt.getTime() <= now.getTime() ||
            ((dayStarts[index] ?? Number.POSITIVE_INFINITY) <= now.getTime() &&
              ((diverStanding.get(index)?.size ?? 0) > 0 ||
                (crewStanding.get(index)?.size ?? 0) > 0))) &&
          (historical || window.endsAt.getTime() >= now.getTime() - ROLL_CALL_RESIDUE_MS),
      )
      .reverse();
    // One head count per meeting day, so an old "not back" never takes a later day's place.
    for (const { window, index: day } of begun) {
      const onDay = { shopId, tripId: trip.id, day };
      const found = dayGaps({
        trip,
        window,
        dayNumber: day + 1,
        now,
        historical,
        checkpoints,
        bookingIds,
        crewIds,
        turnedAwayIds,
        notMade: (dive) => notMade(trip.id, day, dive),
        diverStates: (bookingId) =>
          diverStates(day, bookingId).map((state, index) =>
            recountApplies(projection.recount, {
              ...onDay,
              subjectId: bookingId,
              checkpoint: checkpoints[index] ?? "",
            })
              ? undefined
              : state,
          ),
        crewStates: (personId) =>
          crewStates(day, personId).map((state, index) =>
            recountApplies(crewProjection.recount, {
              ...onDay,
              subjectId: `crew:${personId}`,
              checkpoint: checkpoints[index] ?? "",
            })
              ? undefined
              : state,
          ),
        diverRisk: (id) =>
          hasRecountRisk(rawEvents, projection.recount, trip.id, id, day) ||
          [...(diverStanding.get(-1)?.values() ?? [])].some(
            (mark) => mark.subject === id && mark.status !== "cleared",
          ),
        crewRisk: (id) =>
          hasRecountRisk(rawCrewEvents, crewProjection.recount, trip.id, id, day) ||
          [...(crewStanding.get(-1)?.values() ?? [])].some(
            (mark) => mark.subject === id && mark.status !== "cleared",
          ),
        diverProtected: (id, checkpoint) =>
          recountApplies(projection.recount, { ...onDay, subjectId: id, checkpoint }) ||
          !!diverStanding.get(day)?.get(`${id}\u0000${checkpoint}`)?.evidenceConflict ||
          diverStanding.get(-1)?.get(`${id}\u0000${checkpoint}`)?.status === "not_boarded",
        crewProtected: (id, checkpoint) =>
          recountApplies(crewProjection.recount, {
            ...onDay,
            subjectId: `crew:${id}`,
            checkpoint,
          }) ||
          !!crewStanding.get(day)?.get(`${id}\u0000${checkpoint}`)?.evidenceConflict ||
          crewStanding.get(-1)?.get(`${id}\u0000${checkpoint}`)?.status === "not_boarded",
        // Somebody counted on a later day is not lost from an earlier one (`seenAfter`).
        diverSeenLater: (bookingId, checkpoint) =>
          seenAfter(diverStanding, bookingId, day, checkpoint),
        crewSeenLater: (personId, checkpoint) => seenAfter(crewStanding, personId, day, checkpoint),
        latestEventAt: (checkpoint) => {
          let latest: Date | null = null;
          for (const standing of [diverStanding.get(day), crewStanding.get(day)]) {
            for (const event of standing?.values() ?? []) {
              if (event.checkpoint !== checkpoint || event.status === "cleared") continue;
              if (!latest || event.occurredAt > latest) latest = event.occurredAt;
            }
          }
          return latest;
        },
      });
      for (const row of [found.diver, found.crew, found.dock]) if (row) gaps.push(row);
    }
  }
  return gaps;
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
  const kept = new Map<string, G>();
  for (const gap of gaps) {
    const key = `${gap.tripId}\u0000${half(gap.reason)}`;
    const current = kept.get(key);
    const missing = (row: G) => row.reason === "missing_diver" || row.reason === "missing_crew";
    const newer = (gap.dayNumber ?? 1) > (current?.dayNumber ?? 1);
    if (
      !current ||
      (missing(gap) && !missing(current)) ||
      (missing(gap) === missing(current) && newer)
    ) {
      kept.set(key, gap);
    }
  }
  return gaps.filter((gap) => [...kept.values()].includes(gap));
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
  checkpoints: readonly string[];
  bookingIds: readonly string[];
  crewIds: readonly string[];
  turnedAwayIds: ReadonlySet<string>;
  notMade: (dive: number) => boolean;
  diverStates: (bookingId: string) => ("boarded" | "not_boarded" | undefined)[];
  crewStates: (personId: string) => ("boarded" | "not_boarded" | undefined)[];
  diverRisk: (bookingId: string) => boolean;
  crewRisk: (personId: string) => boolean;
  diverProtected: (bookingId: string, checkpoint: string) => boolean;
  crewProtected: (personId: string, checkpoint: string) => boolean;
  diverSeenLater: (bookingId: string, checkpoint: string) => boolean;
  crewSeenLater: (personId: string, checkpoint: string) => boolean;
  latestEventAt: (checkpoint: string) => Date | null;
}): { diver?: OpenRollCall; crew?: OpenRollCall; dock?: OpenRollCall } {
  const { trip, window, now, historical, checkpoints, bookingIds, crewIds } = input;
  const home = hasReturned(window.endsAt, now);
  const underway = !home;
  const stale =
    !historical && home && window.endsAt.getTime() < now.getTime() - RETURNED_ROLL_CALL_LOOKBACK_MS;

  const population = checkpoints.map(() => 0);
  const recorded = checkpoints.map(() => 0);
  const unaccounted = checkpoints.map(() => 0);
  const notBackAboard = checkpoints.map(() => 0);
  // The crew half, by the identical rules in the same pass.
  const crewPopulation = checkpoints.map(() => 0);
  const crewRecorded = checkpoints.map(() => 0);
  const crewUnaccounted = checkpoints.map(() => 0);
  const crewNotBackAboard = checkpoints.map(() => 0);
  let departureAwaiting = 0;
  // Kept to checkpoints someone started once the scan is done.
  const awaitingAt = new Map<string, number[]>();
  const crewAwaitingAt = new Map<string, number[]>();
  let dockOffBoat = 0;
  let anyEvent = false;

  for (const bookingId of bookingIds) {
    const states = input.diverStates(bookingId);
    if (states.some((state) => state !== undefined)) anyEvent = true;
    if (
      isTurnedAwayOffBoat({ turnedAway: input.turnedAwayIds.has(bookingId), rollCall: states[0] })
    ) {
      dockOffBoat += 1;
    } else if (states[0] === undefined) departureAwaiting += 1;
    if (!inAfterDivePopulation(states) && !input.diverRisk(bookingId)) continue;
    for (const [dive, checkpoint] of checkpoints.entries()) {
      if (dive === 0) continue;
      const state = states[dive];
      population[dive] = (population[dive] ?? 0) + 1;
      const protectedMissing = input.diverProtected(bookingId, checkpoint) === true;
      if (state !== undefined || protectedMissing) recorded[dive] = (recorded[dive] ?? 0) + 1;
      const seenLater = !protectedMissing && input.diverSeenLater(bookingId, checkpoint);
      if (isAccountedForAfterDive(state) || seenLater) continue;
      // The latest checkpoint speaks: "not back" after dive 1 is settled by "back aboard" after a later dive.
      if (
        !protectedMissing &&
        state === "not_boarded" &&
        states.slice(dive + 1).includes("boarded")
      )
        continue;
      unaccounted[dive] = (unaccounted[dive] ?? 0) + 1;
      if (state === "not_boarded") notBackAboard[dive] = (notBackAboard[dive] ?? 0) + 1;
      else if (protectedMissing || !states.slice(dive + 1).includes("boarded")) {
        awaitingAt.set(bookingId, [...(awaitingAt.get(bookingId) ?? []), dive]);
      }
    }
  }

  for (const personId of crewIds) {
    const states = input.crewStates(personId);
    // A crew-only head count is still a roll call.
    if (states.some((state) => state !== undefined)) anyEvent = true;
    if (!inAfterDivePopulation(states) && !input.crewRisk(personId)) continue;
    const missingCrew = states.some((state, dive) => {
      const afterDive = checkpoints[dive];
      return (
        dive >= 1 &&
        state === "not_boarded" &&
        ((afterDive !== undefined && input.crewProtected(personId, afterDive)) ||
          !states.slice(dive + 1).includes("boarded"))
      );
    });
    for (const [dive, checkpoint] of checkpoints.entries()) {
      if (dive === 0) continue;
      const state = states[dive];
      crewPopulation[dive] = (crewPopulation[dive] ?? 0) + 1;
      const protectedMissing = input.crewProtected(personId, checkpoint) === true;
      if (state !== undefined || protectedMissing)
        crewRecorded[dive] = (crewRecorded[dive] ?? 0) + 1;
      const seenLater = !protectedMissing && input.crewSeenLater(personId, checkpoint);
      if (isAccountedForAfterDive(state) || seenLater) continue;
      // The latest checkpoint speaks for crew too.
      if (
        !protectedMissing &&
        state === "not_boarded" &&
        states.slice(dive + 1).includes("boarded")
      )
        continue;
      crewUnaccounted[dive] = (crewUnaccounted[dive] ?? 0) + 1;
      if (state === "not_boarded") crewNotBackAboard[dive] = (crewNotBackAboard[dive] ?? 0) + 1;
      else if (!missingCrew && (protectedMissing || !states.slice(dive + 1).includes("boarded"))) {
        crewAwaitingAt.set(personId, [...(crewAwaitingAt.get(personId) ?? []), dive]);
      }
    }
  }

  let latestMarkedDive = 0;
  for (let dive = 1; dive < checkpoints.length; dive++) {
    if ((recorded[dive] ?? 0) > 0 || (crewRecorded[dive] ?? 0) > 0) latestMarkedDive = dive;
  }
  // Tells a count being taken from one left half done.
  const latestMarked = checkpoints[latestMarkedDive];
  const latestMarkAt =
    latestMarkedDive > 0 && latestMarked !== undefined ? input.latestEventAt(latestMarked) : null;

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
    rosterSize: bookingIds.length,
    underway,
    stale,
    alertedAt: sinceDay(trip.alertedAt),
    shoreAlertedAt: sinceDay(trip.shoreAlertedAt),
    latestMarkedDive,
    latestMarkAt,
  };
  const found: { diver?: OpenRollCall; crew?: OpenRollCall; dock?: OpenRollCall } = {};

  const firstStarted = (awaiting: ReadonlyMap<string, number[]>) => {
    const firsts = new Map<string, number>();
    for (const [id, dives] of awaiting) {
      const started = dives.find((dive) => (recorded[dive] ?? 0) + (crewRecorded[dive] ?? 0) > 0);
      if (started !== undefined) firsts.set(id, started);
    }
    return firsts;
  };
  const notCountedAfterDive = firstStarted(awaitingAt);
  const crewNotCountedAfterDive = firstStarted(crewAwaitingAt);

  // A stated missing diver outranks every other gap, so it is searched across all dives first.
  const missingDive = checkpoints.findIndex(
    (_, dive) => dive >= 1 && (notBackAboard[dive] ?? 0) > 0,
  );
  // Index 0 is `departure`; an after-dive index is its dive number.
  const openDive = checkpoints.findIndex(
    (_, dive) =>
      dive >= 1 &&
      (unaccounted[dive] ?? 0) > 0 &&
      (home || (recorded[dive] ?? 0) > 0) &&
      !input.notMade(dive),
  );
  if (missingDive >= 1) {
    found.diver = {
      ...base,
      reason: "missing_diver",
      diveNumber: missingDive,
      uncounted: notBackAboard[missingDive] ?? 0,
      awaiting: (unaccounted[missingDive] ?? 0) - (notBackAboard[missingDive] ?? 0),
      total: population[missingDive] ?? 0,
      notCountedAfterDive,
    };
  } else if (openDive >= 1) {
    found.diver = {
      ...base,
      reason: "after_dive_uncounted",
      diveNumber: openDive,
      uncounted: unaccounted[openDive] ?? 0,
      awaiting: (unaccounted[openDive] ?? 0) - (notBackAboard[openDive] ?? 0),
      total: population[openDive] ?? 0,
      notCountedAfterDive,
    };
  }

  // Beside the diver row, never instead: a boat can be missing a diver and a divemaster at once.
  const crewMissingDive = checkpoints.findIndex(
    (_, dive) => dive >= 1 && (crewNotBackAboard[dive] ?? 0) > 0,
  );
  const crewOpenDive = checkpoints.findIndex(
    (_, dive) =>
      dive >= 1 &&
      (crewUnaccounted[dive] ?? 0) > 0 &&
      (home || (crewRecorded[dive] ?? 0) > 0) &&
      !input.notMade(dive),
  );
  if (crewMissingDive >= 1) {
    found.crew = {
      ...base,
      reason: "missing_crew",
      diveNumber: crewMissingDive,
      uncounted: crewNotBackAboard[crewMissingDive] ?? 0,
      awaiting: (crewUnaccounted[crewMissingDive] ?? 0) - (crewNotBackAboard[crewMissingDive] ?? 0),
      total: crewPopulation[crewMissingDive] ?? 0,
      notCountedAfterDive: crewNotCountedAfterDive,
    };
  } else if (crewOpenDive >= 1) {
    found.crew = {
      ...base,
      reason: "crew_uncounted",
      diveNumber: crewOpenDive,
      uncounted: crewUnaccounted[crewOpenDive] ?? 0,
      awaiting: (crewUnaccounted[crewOpenDive] ?? 0) - (crewNotBackAboard[crewOpenDive] ?? 0),
      total: crewPopulation[crewOpenDive] ?? 0,
      notCountedAfterDive: crewNotCountedAfterDive,
    };
  }

  // The dock count: never while the boat is out, never as residue, divers only.
  const dockRoster = bookingIds.length - dockOffBoat;
  if (home && !stale && dockRoster > 0) {
    if (!anyEvent) {
      found.dock = {
        ...base,
        reason: "no_roll_call",
        diveNumber: 0,
        uncounted: dockRoster,
        awaiting: dockRoster,
        total: dockRoster,
      };
    } else if (departureAwaiting > 0) {
      found.dock = {
        ...base,
        reason: "departure_uncounted",
        diveNumber: 0,
        uncounted: departureAwaiting,
        awaiting: departureAwaiting,
        total: dockRoster,
      };
    }
  }
  return found;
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
