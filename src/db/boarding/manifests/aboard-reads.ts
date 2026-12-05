import { and, eq, inArray } from "drizzle-orm";
import { rollCallProjectionForDb } from "@/db/boarding/roll-call-causal-store";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import {
  crewMarks,
  markBookingId,
  markCrewPersonId,
  seatMarks,
} from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { bookings, rollCallEvents, tripAssignments } from "@/db/schema";
import { currentMeetingDayMarks, rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  type RollCallCheckpoint,
  rollCallCheckpointOrdinal,
  standingResultMeansSailed,
  type TripManifest,
} from "@/lib/boarding/manifests";
import type { RollCallEventStatus } from "@/lib/boarding/roll-call";
import { type DayMark, unaccountedSubjects } from "@/lib/boarding/roll-call-days";
import type { CountedAboardBlocked } from "@/lib/boarding/roll-call-readiness";
import type { TrainingMarkState } from "@/lib/training/training-mark";
import {
  type AfterDiveRow,
  listDepartureBoardedByTrip,
  listDepartureRollCallByTrip,
  seatRollCallRows,
} from "./checkpoint-reads";

/**
 * **The seats the crew have recorded not back aboard and not counted since**,
 * by trip: the divers a departure page must not call finished.
 *
 * A seat is in the set when its newest word at some after-dive checkpoint is
 * `not_boarded` ("did not come back") and no later after-dive checkpoint has
 * its newest word `boarded`. The latest checkpoint speaks, the rule
 * `homewardCheckpointGap` and Today's missing-diver row (`listRollCallGaps`,
 * `src/features/day/today/today-reader.ts`) keep too: a diver missing after dive 1 and counted aboard
 * after dive 2 is back, and one missing after dive 1 whom nobody has counted
 * since is still not.
 *
 * - **Newest event per seat and checkpoint wins, and a newest `cleared` drops
 *   that checkpoint out**, so a mis-tapped "not back" the crew retracted, or a
 *   correction to `boarded`, leaves nobody here. The same supersession every
 *   roll-call reader in this file applies.
 * - **The dock never raises anyone.** A `not_boarded` there means "never
 *   left" (`standingResultMeansSailed`), benign, and never carried forward as
 *   missing; a later meeting day's dock `boarded` settles an earlier day's
 *   "not back".
 * - **A cancelled booking is nobody**, the guard the siblings carry.
 * - **Divers only.** Missing crew is the crew roll call's
 *   (`listDepartureCrewRollCallByTrip`) and still raises its own row.
 *
 * One grouped query for the trips asked about, never one per seat.
 */
export async function listUnaccountedForByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  return foldUnaccountedByTrip(await seatRollCallRows(db, shopId, tripIds));
}

export function foldUnaccountedByTrip(rows: readonly AfterDiveRow[]): Map<string, Set<string>> {
  // Per trip, oldest first, each mark on its own meeting day: dive numbers are
  // compared within a day, and a later day's `boarded` at the dock or at that
  // checkpoint or a later one settles an earlier day's "not back"
  //.
  // Keyed on the checkpoint's place, not its spelling: "after_dive_02" and
  // "after_dive_2" are one checkpoint.
  const marksByTrip = new Map<string, DayMark[]>();
  for (const row of [...rows].reverse()) {
    const dock = row.checkpoint === "departure";
    const ordinal = dock ? 0 : rollCallCheckpointOrdinal(row.checkpoint as RollCallCheckpoint);
    if (
      !dock &&
      (!row.checkpoint.startsWith("after_dive_") || !Number.isInteger(ordinal) || ordinal < 1)
    )
      continue;
    const marks = marksByTrip.get(row.tripId) ?? [];
    marks.push({
      subject: row.bookingId,
      checkpoint: dock ? "departure" : `after_dive_${ordinal}`,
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
 * **The seats counted aboard while blocked**, per departure and booking, for a
 * finished departure's record: "Sailed · counted aboard at after
 * dive 1 while blocked: no certification on file".
 *
 * Read off the snapshot each `boarded` event keeps (`readiness_status`), never
 * recomputed: readiness today says nothing about readiness at the rail. A
 * record, not a gate; nothing refuses or allows anything on it.
 *
 * - **Only a standing word counts.** The newest event per seat and checkpoint
 *   wins, so a count the crew corrected to `not_boarded` or retracted
 *   (`cleared`) leaves nothing here, the supersession every roll-call reader
 *   applies.
 * - **The earliest checkpoint a seat was counted blocked at** is the one said,
 *   in checkpoint order, so the line names where the trouble started.
 * - **A cancelled booking is nobody.**
 *
 * One grouped query for the trips asked about.
 */
export async function listCountedAboardBlockedByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, Map<string, CountedAboardBlocked>>> {
  const byTrip = new Map<string, Map<string, CountedAboardBlocked>>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      tripId: rollCallEvents.tripId,
      bookingId: markBookingId(),
      checkpoint: rollCallEvents.checkpoint,
      status: rollCallEvents.status,
      readinessStatus: rollCallEvents.readinessStatus,
      readinessBlockers: rollCallEvents.readinessBlockers,
    })
    .from(rollCallEvents)
    .innerJoin(bookings, and(eq(bookings.id, rollCallEvents.bookingId), seatNotCancelled))
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        seatMarks(),
        inArray(rollCallEvents.tripId, [...tripIds]),
      ),
    )
    .orderBy(...newestMarkFirst());
  const seen = new Set<string>();
  const earliest = new Map<
    string,
    { ordinal: number; tripId: string; blocked: CountedAboardBlocked }
  >();
  for (const row of rows) {
    const key = `${row.bookingId}\u0000${row.checkpoint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (row.status !== "boarded" || row.readinessStatus !== "blocked") continue;
    const ordinal = rollCallCheckpointOrdinal(row.checkpoint as RollCallCheckpoint);
    const held = earliest.get(row.bookingId);
    if (held && held.ordinal <= ordinal) continue;
    earliest.set(row.bookingId, {
      ordinal,
      tripId: row.tripId,
      blocked: { checkpoint: row.checkpoint, blockers: row.readinessBlockers ?? [] },
    });
  }
  for (const [bookingId, { tripId, blocked }] of earliest) {
    const seats = byTrip.get(tripId) ?? new Map<string, CountedAboardBlocked>();
    seats.set(bookingId, blocked);
    byTrip.set(tripId, seats);
  }
  return byTrip;
}

/**
 * **One seat's own departure result**, for the diver's own page rather than a
 * staff roster: `boarded`, `not_boarded`, or null where the crew recorded
 * nothing at all.
 *
 * It exists because the thread's after-state must never assert that somebody
 * dived on the strength of a clock (`isAfterTheDive`, src/features/bookings/seat-ladder.ts).
 * A departure roll call is the only direct evidence DiveDay holds about who
 * actually got on the boat, and this is the narrowest possible read of it —
 * one booking, and only the answer, never the recorder, the note or the `seq`.
 *
 * Composed from the trip reader above rather than a second query, so the two
 * cannot drift about what "the latest result" means — including its
 * `cleared`-drops-out rule and its cancelled-booking guard.
 */
export async function departureRollCallForBooking(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  bookingId: string,
): Promise<"boarded" | "not_boarded" | null> {
  const byTrip = await listDepartureRollCallByTrip(db, shopId, [tripId]);
  return byTrip.get(tripId)?.get(bookingId) ?? null;
}

/**
 * **Does the crew's own roll call put this diver on the water?** True on either
 * of the two statements a crew can make that mean the diver went to sea:
 *
 * - `boarded` standing at **any** checkpoint — the dock, or a later after-dive
 *   head count. A diver who joined at the second site has no departure event at
 *   all.
 * - `not_boarded` standing at an **after-dive** checkpoint, which is not "never
 *   came" but **did not come back from the dive**. That is the missing-diver
 *   row, and the diver it is about sailed (`docs/product/glossary.md`,
 *   **sailed**).
 *
 * **A `departure` `not_boarded` is deliberately not read, and that asymmetry is
 * the whole of this function.** At the dock the same word means "never left the
 * dock": the benign half, and the ordinary absence the counter exists to let a
 * shop record. Reading it here would make every walk-away permanently
 * un-markable, which is the failure direction that stops a shop doing its work
 * rather than the one that endangers a diver. The rule is the one
 * `src/features/day/today/today-reader.ts` already writes down at `isAccountedForAfterDive` and
 * `inAfterDivePopulation` (DOM-H3), consumed rather than restated: exactly the
 * population that reader counts as at risk in the water is the population the
 * desk may not call absent.
 *
 * **Persisted rows only, never `carryForwardNotBoarded`.** `implied` is never
 * stored (see {@link standingDiverRollCall}), so a `not_boarded` row at an
 * after-dive checkpoint is always an explicit "did not come back". Running the
 * results through that helper first would carry the dock's `not_boarded` onto
 * every later checkpoint and refuse the mark for the exact case it must allow.
 *
 * The counter's own refusal (`noShowGate`, src/lib/boarding/no-show.ts) asked
 * {@link departureRollCallForBooking} for one slice, which is pinned to the
 * dock and so said nothing at all about either half above. Neither has a
 * departure `boarded`, so "nobody has boarded them" read true and the desk
 * could take a body already in the water off the expected list — well inside
 * the counter's six-hour reach, which covers a whole two-tank morning.
 *
 * **Both halves of the head count.** The diver table answers for the seat; the
 * crew table answers for a staffer who holds a seat on a trip they also crew,
 * which a shop where staff dive too has on most boats. Missing crew outranks a
 * missing diver on this product's own severity ranking, so a reader that saw
 * only `roll_call_events` was unsafe in the narrow case and the review that
 * found it said so. The crew read is a second query on the rare
 * branch rather than a union, because the ordinary seat belongs to somebody who
 * is not on the roster at all.
 *
 * Grouped here rather than in SQL: per checkpoint the newest event wins and a
 * `cleared` newest drops out, the same supersession every other reader in this
 * file applies. The cancelled-booking guard is the sibling's too, for the
 * sibling's reason — a seat given up is refused as `not_booked`, never as a
 * boarding.
 */
export async function onTheWaterByRollCall(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  bookingId: string,
): Promise<OnTheWater> {
  const rows = await db
    .select({
      event: rollCallEvents,
      day: rollCallDayIndex(),
    })
    .from(rollCallEvents)
    .innerJoin(bookings, and(eq(bookings.id, rollCallEvents.bookingId), seatNotCancelled))
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        seatMarks(),
        eq(rollCallEvents.tripId, tripId),
        eq(rollCallEvents.bookingId, bookingId),
      ),
    )
    .orderBy(...newestMarkFirst());
  const diverProjection = await rollCallProjectionForDb(db, rows);
  const effectiveDivers = diverProjection.rows;
  const fromDivers = standingRowMeansSailed(
    effectiveDivers.map(({ event, day }) => ({
      checkpoint: event.checkpoint,
      status: event.status,
      day,
    })),
  );
  if (fromDivers) return fromDivers;

  // **The crew roll call, for a staffer who holds a seat on a trip they crew.**
  // "Missing crew" is severity 2 on this product's own ranking, above a missing
  // diver, on the grounds that the crew are the people most reliably in the
  // water (`docs/product/glossary.md`). Their results live in a different table
  // keyed on the person rather than the booking, so without this read a shop
  // where staff dive too could mark absent the one seat belonging to somebody
  // the crew half of the head count says never came back — seat released, dive
  // day struck, and the two halves of souls-on-board disagreeing about a human
  //.
  //
  // Second query rather than a union, and only when the diver table said
  // nothing: the ordinary seat belongs to somebody who is not on the roster, so
  // the common path pays for one read and this one is the rare branch. The
  // `tripAssignments` join is the crew counterpart of the cancelled-booking
  // guard above — somebody taken off the roster keeps their event rows and must
  // not answer for a crew list they are no longer on.
  const crewRows = await db
    .select({
      event: rollCallEvents,
      day: rollCallDayIndex(),
    })
    .from(rollCallEvents)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, bookingId),
        eq(bookings.personId, rollCallEvents.crewPersonId),
        seatNotCancelled,
      ),
    )
    .innerJoin(
      tripAssignments,
      and(
        eq(tripAssignments.tripId, rollCallEvents.tripId),
        eq(tripAssignments.personId, rollCallEvents.crewPersonId),
      ),
    )
    .where(and(eq(rollCallEvents.shopId, shopId), crewMarks(), eq(rollCallEvents.tripId, tripId)))
    .orderBy(...newestMarkFirst());
  const crewProjection = await rollCallProjectionForDb(db, crewRows);
  const effectiveCrew = crewProjection.rows;
  const fromCrew = standingRowMeansSailed(
    effectiveCrew.map(({ event, day }) => ({
      checkpoint: event.checkpoint,
      status: event.status,
      day,
    })),
  );
  if (fromCrew) return fromCrew;
  return diverProjection.recount.size > 0 || crewProjection.recount.size > 0 ? "uncertain" : null;
}

/**
 * **Which of the two statements put this person at sea**, or null for neither.
 *
 * A boolean was enough while the counter's refusal said the same sentence for
 * both, and a dive-domain-expert review said that sentence was the wrong shape:
 * "the boat's roll call puts that diver on the water, check the manifest" is a
 * rule citation, and for `missing_after_dive` the fact the staffer needs is
 * that a human has recorded that this diver did not come back from a dive —
 * which changes what they do in the next sixty seconds rather than only where
 * they tap.
 *
 * `boarded` wins where both stand: a diver counted back onto the boat at a
 * later checkpoint is aboard, and only the newest word per checkpoint is read
 * at all, so a `missing_after_dive` here is one nothing has retracted.
 */
export type OnTheWater = "boarded" | "missing_after_dive" | "uncertain" | null;

/**
 * Newest-first rows, grouped to one standing result per checkpoint, asked
 * {@link standingResultMeansSailed}. The first row seen for a checkpoint is
 * that checkpoint's standing result; a `cleared` newest answers false, so the
 * checkpoint drops out entirely rather than falling back to an older row.
 *
 * Walked to the end rather than returned on the first hit, because a
 * `boarded` anywhere outranks a `missing_after_dive`: the crew counted this
 * person back, and the checkpoints do not arrive in order here.
 */
function standingRowMeansSailed(
  rows: readonly { checkpoint: string; status: RollCallEventStatus; day: number }[],
): OnTheWater {
  const seen = new Set<string>();
  let missing = false;
  for (const row of rows) {
    const key = `${row.checkpoint}/${row.day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!standingResultMeansSailed(row.checkpoint, row.status)) continue;
    if (row.status === "boarded") return "boarded";
    missing = true;
  }
  return missing ? "missing_after_dive" : null;
}

/**
 * **The crew half of the same question**, for a caller that has to answer
 * "is this checkpoint closed" without opening the manifest.
 *
 * The diver reader above was the whole of what Today knew, which is why Today's
 * departure card could throw confetti at `boarded === booked` while the
 * manifest, reading the same departure, correctly refused: a checkpoint closes
 * only when every booked diver *and* every assigned crew member is accounted
 * for. "Divers alone were never the whole boat" (`docs/product/glossary.md`,
 *).
 *
 * Deliberately the same shape and the same guards as its diver twin, one
 * function above, so the two can never drift into disagreeing about what a
 * latest result is. The `tripAssignments` join is the crew counterpart of that
 * one's cancelled-booking guard: somebody taken off the roster keeps their
 * event rows and must not answer for a crew list they are no longer on.
 */
export async function listDepartureCrewRollCallByTrip(
  db: AppDb,
  shopId: string,
  tripIds: string[],
): Promise<Map<string, Map<string, "boarded" | "not_boarded">>> {
  const byTrip = new Map<string, Map<string, "boarded" | "not_boarded">>();
  if (tripIds.length === 0) return byTrip;
  const rows = await db
    .select({
      tripId: rollCallEvents.tripId,
      personId: markCrewPersonId(),
      status: rollCallEvents.status,
    })
    .from(rollCallEvents)
    .innerJoin(
      tripAssignments,
      and(
        eq(tripAssignments.tripId, rollCallEvents.tripId),
        eq(tripAssignments.personId, rollCallEvents.crewPersonId),
      ),
    )
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        crewMarks(),
        inArray(rollCallEvents.tripId, tripIds),
        eq(rollCallEvents.checkpoint, "departure"),
        currentMeetingDayMarks(),
      ),
    )
    .orderBy(...newestMarkFirst());
  // Newest first, so the first row seen per person is their latest event.
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.tripId}\0${row.personId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // A `cleared` row is staff undoing a mistake: the person has a latest event
    // and it is neither result, so they drop out entirely rather than being
    // remembered as their previous one.
    if (row.status !== "boarded" && row.status !== "not_boarded") continue;
    const states = byTrip.get(row.tripId) ?? new Map<string, "boarded" | "not_boarded">();
    states.set(row.personId, row.status);
    byTrip.set(row.tripId, states);
  }
  return byTrip;
}

/**
 * **The departures whose dock roll call was taken at all**: any departure
 * checkpoint event recording a result (`boarded` or `not_boarded`), whatever
 * has happened to its booking since and whatever later undid it.
 *
 * Deliberately **not** the cancelled-booking-guarded readers above: they
 * answer who is aboard, and a seat cancelled after it was boarded is nobody.
 * This answers whether the crew stood at the dock and counted, which that
 * cancel does not unsay. A finished departure's record reads it, so a boat whose whole roster stayed ashore, or whose
 * boarded seats were cancelled, never reads "No roll call taken".
 */
export async function departureRollCallTakenTripIds(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Set<string>> {
  if (tripIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ tripId: rollCallEvents.tripId })
    .from(rollCallEvents)
    .where(
      and(
        eq(rollCallEvents.shopId, shopId),
        seatMarks(),
        inArray(rollCallEvents.tripId, [...tripIds]),
        eq(rollCallEvents.checkpoint, "departure"),
        inArray(rollCallEvents.status, ["boarded", "not_boarded"]),
      ),
    );
  return new Set(rows.map((row) => row.tripId));
}

/**
 * The flat view of {@link listDepartureBoardedByTrip}: every booking aboard
 * across the given trips. This is the manifest's half of the coupling task 149
 * closes from the other side (`checkedIn` on `ManifestDiverInput`) —
 * arrival used to have exactly one reader in the app, the check-in page,
 * and boarding was invisible there.
 */
export async function listDepartureBoardedBookingIds(
  db: AppDb,
  shopId: string,
  tripIds: string[],
): Promise<Set<string>> {
  const byTrip = await listDepartureBoardedByTrip(db, shopId, tripIds);
  const boarded = new Set<string>();
  for (const aboard of byTrip.values()) for (const id of aboard) boarded.add(id);
  return boarded;
}

/**
 * The manifest is a derived safety view, never a separate roster people can
 * accidentally edit out of sync. Every active booking starts from the trip
 * roster and is joined with the shared readiness, fit, and roll-call records.
 */
/** A standing training mark as the manifest prints it; null for none, or one that no longer stands. */
export function trainingDiveOf(
  mark: TrainingMarkState | undefined,
  identityHeld: boolean,
  siteAttributionUnknown: boolean,
): TripManifest["divers"][number]["trainingDive"] {
  // Aboard means the course's own instructor, the same answer
  // readiness reads to take the course's level.
  return mark?.valid && !identityHeld
    ? {
        courseTitle: mark.enrollmentCourseTitle,
        ...(mark.enrollmentCourse ? { intro: mark.enrollmentCourse.intro } : {}),
        instructorAboard: mark.courseInstructorAboard,
        overRatio: mark.overRatio ?? false,
        ...(siteAttributionUnknown ? { siteAttributionUnknown: true } : {}),
      }
    : null;
}
