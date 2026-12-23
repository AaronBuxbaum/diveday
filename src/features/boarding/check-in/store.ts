import { and, asc, desc, eq, gt, gte, inArray, lte, ne, or } from "drizzle-orm";
import { requireActiveStaffId } from "@/db/accounts/authz";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import {
  departureRollCallForBooking,
  listAfterDiveRollCallByTrip,
  listDepartureBoardedBookingIds,
} from "@/db/boarding/manifests";
import { getBookingReadiness, listTripsReadiness } from "@/db/boarding/readiness";
import { lockSeat } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { personSearchMatch } from "@/db/people/person-search";
import { recordActivityRow } from "@/db/platform/operations";
import {
  bookingArrivalEvents,
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  priorVisits,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";

import { ARRIVAL_RETRACTION_SUPERSEDED } from "@/lib/boarding/arrival";
import {
  OFFLINE_EVENT_SKEW_MS,
  offlineEventInstant,
  offlineEventOutOfBounds,
} from "@/lib/boarding/offline-events";
import { hasArrived, type StandingArrival } from "@/lib/boarding/presence";
import type { ReadinessResult } from "@/lib/boarding/readiness";
import { runningLateShown } from "@/lib/boarding/running-late";
import { priorVisitStanding } from "@/lib/people/prior-visits";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { arrivalsWindow } from "@/lib/trips/departure-clock";
import type {
  ArrivalOfflineInput,
  CheckInOutcome,
  CheckInQueueRow,
  UndoCheckInOutcome,
} from "./types";

/** Whether any departure has someone to check in right now. Today shows its arrival lookup on this. */
export async function hasArrivals(db: AppDb, shopId: string, now: Date = nowDate()) {
  const arrivals = arrivalsWindow(now);
  const [row] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        seatNotCancelled,
        gte(trips.startsAt, arrivals.from),
        lte(trips.startsAt, arrivals.to),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The counter queue: a bounded, day-of read on the shared operational horizon. Readiness always comes
 * from the shared service, never a second gate. `tripId` narrows the read to one departure.
 */
export async function listCheckInQueue(
  db: AppDb,
  shopId: string,
  options: { query?: string; now?: Date; tripId?: string } = {},
): Promise<CheckInQueueRow[]> {
  const now = options.now ?? nowDate();
  const arrivals = arrivalsWindow(now);
  const query = options.query?.trim() ?? "";
  const queryFilter = query
    ? or(
        personSearchMatch(peopleWithRemoved, { shopId, query }),
        isUuid(query) ? eq(bookings.id, query) : undefined,
      )
    : undefined;
  const rows = await db
    .select({
      bookingId: bookings.id,
      personId: peopleWithRemoved.id,
      personName: peopleWithRemoved.fullName,
      email: peopleWithRemoved.email,
      dateOfBirth: peopleWithRemoved.dateOfBirth,
      identityBookedAs: bookings.identityBookedAs,
      tripId: tripsWithDeleted.id,
      tripTitle: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      bookingStatus: bookings.status,
      checkedIn: seatCheckedIn,
      turnedAwayReason: bookings.turnedAwayReason,
      turnedAwayAt: bookings.turnedAwayAt,
      runningLateAt: bookings.runningLateAt,
      emergencyContactName: peopleWithRemoved.emergencyContactName,
      emergencyContactPhone: peopleWithRemoved.emergencyContactPhone,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        seatNotCancelled,
        gte(tripsWithDeleted.startsAt, arrivals.from),
        lte(tripsWithDeleted.startsAt, arrivals.to),
        options.tripId ? eq(tripsWithDeleted.id, options.tripId) : undefined,
        queryFilter,
      ),
    )
    .orderBy(asc(tripsWithDeleted.startsAt), asc(peopleWithRemoved.fullName));

  const tripIds = [...new Set(rows.map((row) => row.tripId))];
  const readinessByBooking = new Map<string, ReadinessResult>();
  const readinessRows = await listTripsReadiness(db, shopId, tripIds, now);
  for (const row of readinessRows) {
    readinessByBooking.set(row.booking.id, row.readiness);
  }
  const boardedBookingIds = await listDepartureBoardedBookingIds(db, shopId, tripIds);
  const afterDiveByTrip = await listAfterDiveRollCallByTrip(db, shopId, tripIds);
  const history = await queueVisitHistory(db, shopId, rows, arrivals.to);

  return rows.map(({ emergencyContactName, emergencyContactPhone, ...row }) => ({
    ...row,
    bookingStatus: row.bookingStatus as "booked" | "no_show",
    runningLateAt: runningLateShown(row),
    boarded: boardedBookingIds.has(row.bookingId),
    onTheWater: boardedBookingIds.has(row.bookingId)
      ? "boarded"
      : (afterDiveByTrip.get(row.tripId)?.get(row.bookingId) ?? null),
    missingEmergencyContact: !emergencyContactName || !emergencyContactPhone,
    firstVisit: history.firstVisitBookingIds.has(row.bookingId),
    readiness: readinessByBooking.get(row.bookingId) ?? {
      status: "blocked",
      blockers: [{ code: "readiness_unavailable" }],
    },
  }));
}

/**
 * Which of the queue's seats are their diver's first with this shop, in two batched reads. A diver holds
 * at most one seat per boat (unique `(trip_id, person_id)`), so counting bookings counts departures. Any
 * imported visit counts, whatever its date: this may withhold the greeting but never greet a regular.
 */
async function queueVisitHistory(
  db: AppDb,
  shopId: string,
  rows: readonly { bookingId: string; personId: string; startsAt: Date }[],
  through: Date,
): Promise<{ firstVisitBookingIds: Set<string> }> {
  const firstVisitBookingIds = new Set<string>();
  const personIds = [...new Set(rows.map((row) => row.personId))];
  if (personIds.length === 0) return { firstVisitBookingIds };

  const [bookingRows, priorVisitRows] = await Promise.all([
    db
      .select({ personId: bookings.personId, startsAt: trips.startsAt })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, shopId),
          inArray(bookings.personId, personIds),
          seatNotCancelled,
          ne(bookings.status, "no_show"),
          lte(trips.startsAt, through),
        ),
      ),
    db
      .select({ personId: priorVisits.personId, statusLabel: priorVisits.statusLabel })
      .from(priorVisits)
      .where(and(eq(priorVisits.shopId, shopId), inArray(priorVisits.personId, personIds))),
  ]);

  const migrated = new Set(
    priorVisitRows
      .filter((visit) => priorVisitStanding(visit.statusLabel) !== "did_not_happen")
      .map((visit) => visit.personId),
  );
  const startsByPerson = new Map<string, number[]>();
  for (const booking of bookingRows) {
    const list = startsByPerson.get(booking.personId);
    if (list) list.push(booking.startsAt.getTime());
    else startsByPerson.set(booking.personId, [booking.startsAt.getTime()]);
  }
  for (const row of rows) {
    if (migrated.has(row.personId)) continue;
    const starts = startsByPerson.get(row.personId) ?? [];
    const upToHere = starts.filter((start) => start <= row.startsAt.getTime()).length;
    if (upToHere === 1) firstVisitBookingIds.add(row.bookingId);
  }
  return { firstVisitBookingIds };
}

/**
 * The newest arrival on one seat's current life. `desc(occurredAt), desc(createdAt), desc(seq)`, as
 * `recordRollCall` orders: `occurred_at` ties under a batched offline sync.
 */
type NewestArrival = {
  status: StandingArrival;
  occurredAt: Date;
  clientEventId: string | null;
};

async function newestArrivalEvent(
  tx: DbExecutor,
  booking: { id: string; tripId: string; arrivalTrailAfterSeq: number | null },
  shopId: string,
): Promise<NewestArrival | undefined> {
  const [newest] = await tx
    .select({
      status: bookingArrivalEvents.status,
      occurredAt: bookingArrivalEvents.occurredAt,
      clientEventId: bookingArrivalEvents.clientEventId,
    })
    .from(bookingArrivalEvents)
    .where(
      and(
        eq(bookingArrivalEvents.shopId, shopId),
        eq(bookingArrivalEvents.tripId, booking.tripId),
        eq(bookingArrivalEvents.bookingId, booking.id),
        // The seat's current life only (`sinceSeatReopened`, arrival-provenance.ts).
        booking.arrivalTrailAfterSeq === null
          ? undefined
          : gt(bookingArrivalEvents.seq, booking.arrivalTrailAfterSeq),
      ),
    )
    .orderBy(
      desc(bookingArrivalEvents.occurredAt),
      desc(bookingArrivalEvents.createdAt),
      desc(bookingArrivalEvents.seq),
    )
    .limit(1);
  return newest;
}

/** The newest row on the seat's whole trail, earlier lives included: what a queued tap is judged against. */
async function newestOnWholeTrail(
  tx: DbExecutor,
  booking: { id: string; tripId: string; arrivalTrailAfterSeq: number | null },
  shopId: string,
  newestThisLife: NewestArrival | undefined,
): Promise<NewestArrival | undefined> {
  if (booking.arrivalTrailAfterSeq === null) return newestThisLife;
  return newestArrivalEvent(tx, { ...booking, arrivalTrailAfterSeq: null }, shopId);
}

/** Has this exact queued tap already been applied? A retried sync must not check a diver in twice. */
async function appliedArrivalEvent(
  tx: DbExecutor,
  shopId: string,
  clientEventId: string,
): Promise<{ id: string; bookingId: string; status: "arrived" | "cleared" } | undefined> {
  const [existing] = await tx
    .select({
      id: bookingArrivalEvents.id,
      bookingId: bookingArrivalEvents.bookingId,
      status: bookingArrivalEvents.status,
    })
    .from(bookingArrivalEvents)
    .where(
      and(
        eq(bookingArrivalEvents.shopId, shopId),
        eq(bookingArrivalEvents.clientEventId, clientEventId),
      ),
    )
    .limit(1);
  return existing;
}

/** An id reused for another seat or the opposite statement is a conflict, never a duplicate. */
function sameArrivalOperation(
  applied: { bookingId: string; status: "arrived" | "cleared" },
  bookingId: string,
  status: "arrived" | "cleared",
): boolean {
  return applied.bookingId === bookingId && applied.status === status;
}

/**
 * The two orderings an offline arrival is subject to, shared by check-in and undo:
 * - Newest wins, strictly (`>`), so a device's batch sharing one millisecond applies in queue order.
 * - A retraction is a compare-and-set on the arrival it names (ADR 20260815-an-offline-retraction-names-its-target).
 * An undo that names nothing is newest-wins only: older builds queued it without the field.
 */
function offlineArrivalRefusal(input: {
  newest: NewestArrival | undefined;
  occurredAt: Date;
  retractsClientEventId?: string;
}): "newer_event_exists" | typeof ARRIVAL_RETRACTION_SUPERSEDED | null {
  const { newest } = input;
  if (newest && newest.occurredAt > input.occurredAt) return "newer_event_exists";
  if (
    input.retractsClientEventId &&
    newest?.clientEventId?.toLowerCase() !== input.retractsClientEventId.toLowerCase()
  ) {
    return ARRIVAL_RETRACTION_SUPERSEDED;
  }
  return null;
}

/**
 * A queued tap is refused as `snapshot_invalid` when the seat was claimed, reopened, or moved out of
 * the tap's arrivals window after the tablet saved its copy: it was about somebody or some day else.
 */
function offlineTapAboutAnotherSeatOrDay(
  booking: { claimedAt: Date | null; seatReopenedAt: Date | null; tripStartsAt: Date },
  input: { occurredAt?: Date; offlineSnapshotSavedAt?: Date },
): boolean {
  // `savedAt` is the tablet's clock, allowed up to the skew ahead of ours: a copy counts as saved after a
  // change only when saved more than the skew after it.
  for (const changedAt of [booking.claimedAt, booking.seatReopenedAt]) {
    if (
      changedAt &&
      (!input.offlineSnapshotSavedAt ||
        changedAt.getTime() > input.offlineSnapshotSavedAt.getTime() - OFFLINE_EVENT_SKEW_MS)
    ) {
      return true;
    }
  }
  if (!input.occurredAt) return false;
  const window = arrivalsWindow(input.occurredAt);
  return booking.tripStartsAt < window.from || booking.tripStartsAt > window.to;
}

/** Record a counter check-in atomically. Check-in is not boarding: the manifest gates readiness itself. */
export async function checkInBooking(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    recordedByPersonId: string;
    now?: Date;
  } & ArrivalOfflineInput,
): Promise<CheckInOutcome> {
  const now = input.now ?? nowDate();
  const source = input.source ?? "live";
  // A device clock ahead of ours must not outrank a later live tap.
  const occurredAt = offlineEventInstant(input.occurredAt, now);
  return db.transaction(async (tx) => {
    const recordedBy = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
    if (!recordedBy) return { ok: false, reason: "staff_not_found" };

    const seat = await lockSeat(tx, input);
    if (!seat) return { ok: false, reason: "not_found" };
    const tripId = seat.departureId;
    if (input.expectedTripId && input.expectedTripId !== tripId) {
      return { ok: false, reason: input.source === "offline" ? "snapshot_invalid" : "not_found" };
    }
    const [booking] = await seat.seatRows(
      tx
        .select({
          id: bookings.id,
          status: bookings.status,
          arrivalTrailAfterSeq: bookings.arrivalTrailAfterSeq,
          claimedAt: bookings.claimedAt,
          seatReopenedAt: bookings.seatReopenedAt,
          tripStartsAt: tripsWithDeleted.startsAt,
          tripId: tripsWithDeleted.id,
          tripStatus: tripsWithDeleted.status,
          personId: peopleWithRemoved.id,
          personName: peopleWithRemoved.fullName,
        })
        .from(bookings)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, tripId),
          ),
        )
        .limit(1),
      [bookings, peopleWithRemoved],
    );
    if (!booking) return { ok: false, reason: "not_found" };
    // Before anything a retried sync could repeat.
    if (source === "offline" && input.clientEventId) {
      const applied = await appliedArrivalEvent(tx, input.shopId, input.clientEventId);
      if (applied) {
        if (!sameArrivalOperation(applied, booking.id, "arrived")) {
          return { ok: false, reason: "snapshot_invalid" };
        }
        return { ok: true, bookingId: booking.id, personName: booking.personName, duplicate: true };
      }
    }
    // Read under the seat's lock: a second device greeting the same diver waits and finds them seen.
    const newest = await newestArrivalEvent(tx, booking, input.shopId);
    if (booking.status === "booked" && hasArrived(newest?.status)) {
      return { ok: true, bookingId: booking.id, personName: booking.personName, duplicate: true };
    }
    if (booking.status !== "booked" || booking.tripStatus !== "scheduled") {
      return { ok: false, reason: "not_bookable" };
    }
    if (source === "offline") {
      if (
        offlineEventOutOfBounds({
          clientEventId: input.clientEventId,
          offlineSnapshotSavedAt: input.offlineSnapshotSavedAt,
          occurredAt: input.occurredAt ?? now,
        })
      ) {
        return { ok: false, reason: "snapshot_invalid" };
      }
      if (offlineTapAboutAnotherSeatOrDay(booking, input)) {
        return { ok: false, reason: "snapshot_invalid" };
      }
      const refusal = offlineArrivalRefusal({
        newest: await newestOnWholeTrail(tx, booking, input.shopId, newest),
        occurredAt,
      });
      if (refusal) return { ok: false, reason: "newer_event_exists" };
    }

    // Live readiness, re-read now on both doors: an offline tap gets no way around it.
    const readiness = await getBookingReadiness(tx as DbExecutor, input.shopId, booking.id);
    if (readiness?.status !== "ready") {
      return {
        ok: false,
        reason: "not_ready",
        blockers: readiness?.blockers,
        tripId: booking.tripId,
      };
    }

    // Arrival is not a seat status. An arrived diver is no longer late.
    const [updated] = await tx
      .update(bookings)
      .set({ runningLateAt: null })
      .where(and(eq(bookings.id, booking.id), eq(bookings.status, "booked")))
      .returning({ id: bookings.id });
    if (!updated) return { ok: false, reason: "not_bookable" };

    // The only record of an arrival: every reader of "checked in" reads this trail.
    await tx.insert(bookingArrivalEvents).values({
      shopId: input.shopId,
      tripId: booking.tripId,
      bookingId: booking.id,
      recordedByPersonId: recordedBy,
      status: "arrived",
      source,
      clientEventId: source === "offline" ? (input.clientEventId ?? null) : null,
      offlineSnapshotSavedAt: source === "offline" ? (input.offlineSnapshotSavedAt ?? null) : null,
      occurredAt,
    });
    // Inside this transaction, so a check-in whose handoff line failed to write cannot commit.
    await recordActivityRow(tx, {
      shopId: input.shopId,
      tripId: booking.tripId,
      bookingId: booking.id,
      subjectPersonId: booking.personId,
      actorPersonId: recordedBy,
      code: "counter_check_in",
      params: { diver: booking.personName },
      occurredAt,
    });
    return { ok: true, bookingId: booking.id, personName: booking.personName };
  });
}

/** Clear a counter check-in (re-tap undo). The trail keeps both taps. Never touches the manifest. */
export async function undoCheckInBooking(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    recordedByPersonId: string;
    now?: Date;
    /** The `clientEventId` of the arrival this undo takes back; absent on a live tap. */
    retractsClientEventId?: string;
  } & ArrivalOfflineInput,
): Promise<UndoCheckInOutcome> {
  const now = input.now ?? nowDate();
  const source = input.source ?? "live";
  // A device clock ahead of ours must not outrank a later live tap.
  const occurredAt = offlineEventInstant(input.occurredAt, now);
  return db.transaction(async (tx) => {
    const recordedBy = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
    if (!recordedBy) return { ok: false, reason: "staff_not_found" };

    const seat = await lockSeat(tx, input);
    if (!seat) return { ok: false, reason: "not_found" };
    const tripId = seat.departureId;
    if (input.expectedTripId && input.expectedTripId !== tripId) {
      return { ok: false, reason: input.source === "offline" ? "snapshot_invalid" : "not_found" };
    }
    const [booking] = await seat.seatRows(
      tx
        .select({
          id: bookings.id,
          status: bookings.status,
          arrivalTrailAfterSeq: bookings.arrivalTrailAfterSeq,
          claimedAt: bookings.claimedAt,
          seatReopenedAt: bookings.seatReopenedAt,
          tripStartsAt: tripsWithDeleted.startsAt,
          tripId: tripsWithDeleted.id,
          personName: peopleWithRemoved.fullName,
        })
        .from(bookings)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.tripId, tripId),
          ),
        )
        .limit(1),
      [bookings, peopleWithRemoved],
    );
    if (!booking) return { ok: false, reason: "not_found" };
    if (source === "offline" && input.clientEventId) {
      const applied = await appliedArrivalEvent(tx, input.shopId, input.clientEventId);
      if (applied) {
        if (!sameArrivalOperation(applied, booking.id, "cleared")) {
          return { ok: false, reason: "snapshot_invalid" };
        }
        return { ok: true, bookingId: booking.id, personName: booking.personName, duplicate: true };
      }
    }
    // A released or cancelled seat is not checked in, whatever its trail says.
    if (booking.status !== "booked") return { ok: false, reason: "not_checked_in" };
    const newest = await newestArrivalEvent(tx, booking, input.shopId);
    // Idempotent, and ahead of the compare-and-set: the seat is already off the queue.
    if (!hasArrived(newest?.status)) {
      return { ok: true, bookingId: booking.id, personName: booking.personName, duplicate: true };
    }
    if (source === "offline") {
      if (
        offlineEventOutOfBounds({
          clientEventId: input.clientEventId,
          offlineSnapshotSavedAt: input.offlineSnapshotSavedAt,
          occurredAt: input.occurredAt ?? now,
        })
      ) {
        return { ok: false, reason: "snapshot_invalid" };
      }
      if (offlineTapAboutAnotherSeatOrDay(booking, input)) {
        return { ok: false, reason: "snapshot_invalid" };
      }
      const refusal = offlineArrivalRefusal({
        newest: await newestOnWholeTrail(tx, booking, input.shopId, newest),
        occurredAt,
        retractsClientEventId: input.retractsClientEventId,
      });
      if (refusal) return { ok: false, reason: refusal };
      // Aboard outranks the desk: an offline "never turned up" synced after the rail boarded the diver is
      // refused. Offline only. A read of roll call, never a write (ADR 20260907-the-counter-survives-offline).
      if (
        (await departureRollCallForBooking(tx, {
          shopId: input.shopId,
          tripId: booking.tripId,
          bookingId: booking.id,
        })) === "boarded"
      ) {
        return { ok: false, reason: "boarded" };
      }
    }

    await tx.insert(bookingArrivalEvents).values({
      shopId: input.shopId,
      tripId: booking.tripId,
      bookingId: booking.id,
      recordedByPersonId: recordedBy,
      status: "cleared",
      source,
      clientEventId: source === "offline" ? (input.clientEventId ?? null) : null,
      offlineSnapshotSavedAt: source === "offline" ? (input.offlineSnapshotSavedAt ?? null) : null,
      occurredAt,
    });
    await recordActivityRow(tx, {
      shopId: input.shopId,
      tripId: booking.tripId,
      bookingId: booking.id,
      actorPersonId: recordedBy,
      code: "counter_check_in_undone",
      params: { diver: booking.personName },
      occurredAt,
    });
    return { ok: true, bookingId: booking.id, personName: booking.personName };
  });
}
