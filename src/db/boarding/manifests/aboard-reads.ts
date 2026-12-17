import { and, eq, getViewSelectedFields, inArray } from "drizzle-orm";
import { rollCallProjectionForDb } from "@/db/boarding/roll-call-causal-store";
import { newestMarkFirst } from "@/db/boarding/roll-call-order";
import { markBookingId, markCrewPersonId } from "@/db/boarding/roll-call-subject";
import type { AppDb, DbExecutor } from "@/db/client";
import { bookings, crewMarks, seatMarks, tripAssignments } from "@/db/schema";
import { currentMeetingDayMarks, rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import {
  type RollCallCheckpoint,
  rollCallCheckpointOrdinal,
  standingResultMeansSailed,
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
 * Seats recorded not back aboard and not counted since, by trip: newest word per seat and checkpoint wins,
 * `cleared` drops out, the latest checkpoint speaks (as `listRollCallGaps`). The dock never raises anyone; cancelled
 * bookings are nobody; divers only (crew: `listDepartureCrewRollCallByTrip`). One grouped query.
 */
export async function listUnaccountedForByTrip(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  return foldUnaccountedByTrip(await seatRollCallRows(db, shopId, tripIds));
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
 * Seats counted aboard while blocked, from each event's `readiness_status` snapshot, never recomputed; a record, not
 * a gate. Standing words only; the earliest such checkpoint is named. One grouped query.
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
      tripId: seatMarks.tripId,
      bookingId: markBookingId(seatMarks),
      checkpoint: seatMarks.checkpoint,
      status: seatMarks.status,
      readinessStatus: seatMarks.readinessStatus,
      readinessBlockers: seatMarks.readinessBlockers,
    })
    .from(seatMarks)
    .innerJoin(bookings, and(eq(bookings.id, seatMarks.bookingId), seatNotCancelled))
    .where(and(eq(seatMarks.shopId, shopId), inArray(seatMarks.tripId, [...tripIds])))
    .orderBy(...newestMarkFirst(seatMarks));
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

/** One seat's departure result for the diver's page (never inferred from a clock), composed from the trip reader. */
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
 * Whether the crew's roll call puts this diver on the water: `boarded` at any checkpoint, or `not_boarded` after a
 * dive (did not come back). A dock `not_boarded` is deliberately ignored (the benign walk-away; DOM-H3), and persisted
 * rows only, never `carryForwardNotBoarded`. Reads the crew trail too for a staffer holding a seat. Newest per
 * checkpoint wins; cancelled seats are refused as `not_booked`.
 */
export async function onTheWaterByRollCall(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  bookingId: string,
): Promise<OnTheWater> {
  const rows = await db
    .select({
      event: getViewSelectedFields(seatMarks),
      day: rollCallDayIndex(seatMarks),
    })
    .from(seatMarks)
    .innerJoin(bookings, and(eq(bookings.id, seatMarks.bookingId), seatNotCancelled))
    .where(
      and(
        eq(seatMarks.shopId, shopId),
        eq(seatMarks.tripId, tripId),
        eq(seatMarks.bookingId, bookingId),
      ),
    )
    .orderBy(...newestMarkFirst(seatMarks));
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

  // The crew roll call for a staffer seated on a trip they crew (missing crew outranks a missing diver).
  // A second query only when the diver table said nothing; `tripAssignments` drops people taken off the roster.
  const crewRows = await db
    .select({
      event: getViewSelectedFields(crewMarks),
      day: rollCallDayIndex(crewMarks),
    })
    .from(crewMarks)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, bookingId),
        eq(bookings.personId, crewMarks.crewPersonId),
        seatNotCancelled,
      ),
    )
    .innerJoin(
      tripAssignments,
      and(
        eq(tripAssignments.tripId, crewMarks.tripId),
        eq(tripAssignments.personId, crewMarks.crewPersonId),
      ),
    )
    .where(and(eq(crewMarks.shopId, shopId), eq(crewMarks.tripId, tripId)))
    .orderBy(...newestMarkFirst(crewMarks));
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

/** Which statement put them at sea, or null; `boarded` wins, and `missing_after_dive` is one nothing retracted. */
export type OnTheWater = "boarded" | "missing_after_dive" | "uncertain" | null;

/** One standing result per checkpoint via {@link standingResultMeansSailed}; walked to the end so `boarded` outranks. */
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
 * The crew half, so a checkpoint closes only when every diver and assigned crew member is accounted for. Same shape
 * and guards as the diver reader; `tripAssignments` drops people taken off the roster.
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
      tripId: crewMarks.tripId,
      personId: markCrewPersonId(crewMarks),
      status: crewMarks.status,
    })
    .from(crewMarks)
    .innerJoin(
      tripAssignments,
      and(
        eq(tripAssignments.tripId, crewMarks.tripId),
        eq(tripAssignments.personId, crewMarks.crewPersonId),
      ),
    )
    .where(
      and(
        eq(crewMarks.shopId, shopId),
        inArray(crewMarks.tripId, tripIds),
        eq(crewMarks.checkpoint, "departure"),
        currentMeetingDayMarks(crewMarks),
      ),
    )
    .orderBy(...newestMarkFirst(crewMarks));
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

/** Departures whose dock roll call was taken at all, whatever later happened to bookings, so a finished record never reads "No roll call taken". */
export async function departureRollCallTakenTripIds(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Set<string>> {
  if (tripIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ tripId: seatMarks.tripId })
    .from(seatMarks)
    .where(
      and(
        eq(seatMarks.shopId, shopId),
        inArray(seatMarks.tripId, [...tripIds]),
        eq(seatMarks.checkpoint, "departure"),
        inArray(seatMarks.status, ["boarded", "not_boarded"]),
      ),
    );
  return new Set(rows.map((row) => row.tripId));
}

/** Every booking aboard across the trips, flat (see {@link listDepartureBoardedByTrip}). */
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
