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

/**
 * Whether any departure has someone to check in right now — the arrivals
 * window `listCheckInQueue` reads, with no query. Today shows its arrival
 * lookup on this, not on its own spine, so the search is there the evening
 * before a dawn boat and the afternoon after the last one sailed.
 */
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
 * The counter queue is intentionally a bounded, day-of read: the arrivals lens
 * on the shared operational horizon (`src/lib/day/operational-window.ts`), never a
 * freestanding window of its own. A scanner that types a booking id into the
 * search box gets the same result as a name/email/phone search, while the
 * default view stays small enough to use one-handed on a phone. Readiness
 * always comes from the shared service, never a second gate.
 *
 * The person half of the search is `personSearchMatch`
 * (`src/db/people/person-search.ts`), so Today's arrival lookup finds a diver by
 * name, email or phone exactly as the diver search does.
 *
 * `tripId` narrows the read to one departure: the Trip page, once arrivals open.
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
  // The other half of what "on the water" means, for the no-show door. One
  // grouped query for the queue's trips, beside the departure read rather than
  // instead of it — the badge needs the dock and the gate needs both.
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
 * Which of the queue's seats are their diver's **first** with this shop.
 *
 * Two batched reads over the queue's person ids, never one per row: every
 * booking they hold up to the end of the arrivals window, and every visit a
 * migration carried across. A seat is a first visit when the diver has exactly
 * one booking at or before this departure and no imported history at all.
 *
 * **Counting booking rows here is counting departures.** `bookings` carries a
 * unique index on `(trip_id, person_id)`, so a diver holds at most one seat on
 * any one boat: a party is one row per *person* — every seat a name the
 * organizer typed, resolved to its own `people` row (ADR
 * 20260804-seat-claim-links) — and never several rows riding under the
 * organizer's id. So a family of four on their first day is four divers with one
 * booking each, and every one of them is greeted. Reading the
 * count the other way suggests a distinct-departure count; that is
 * the same number, and `check-in.test.ts` pins the constraint it rests on.
 *
 * **Deliberately looser than `src/features/after-the-dive/recap/store.ts` in one direction only.** Recap
 * places an imported visit against the trip's *shop-local* day
 * (`visitedOn <= tripLocalDay`) before counting it; this counts any imported
 * visit the prior system did not mark as never-happened, whatever its date. The
 * difference can only ever *withhold* the greeting — from a diver whose old
 * system holds a future-dated line — and withholding it from a regular is the
 * failure that matters. Claiming a first visit for someone on their thirtieth
 * is the one outcome this must never produce, so the reader that would need the
 * shop's timezone to be marginally more generous does not ask for it.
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
 * The newest arrival statement standing for one seat's current life, or
 * nothing.
 *
 * `desc(occurredAt), desc(createdAt), desc(seq)` — the same three keys
 * `recordRollCall` and `recordPreDepartureCheck` read their own trails back
 * by, and for the same reason: `occurred_at` ties constantly under a frozen
 * clock or a batched offline sync, so the last-appended row has to be the one
 * that wins or the device and the server order two taps differently.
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

/**
 * The newest row on the seat's whole trail, earlier lives included: what a
 * queued tap's ordering is judged against. A later correction made before the
 * seat reopened still outranks a tap older than it.
 */
async function newestOnWholeTrail(
  tx: DbExecutor,
  booking: { id: string; tripId: string; arrivalTrailAfterSeq: number | null },
  shopId: string,
  newestThisLife: NewestArrival | undefined,
): Promise<NewestArrival | undefined> {
  if (booking.arrivalTrailAfterSeq === null) return newestThisLife;
  return newestArrivalEvent(tx, { ...booking, arrivalTrailAfterSeq: null }, shopId);
}

/**
 * Has this exact queued tap already been applied? A sync that succeeded and
 * whose response never reached the boat is retried, and without this the diver
 * would be checked in twice and the trail would say two people arrived.
 *
 * Shop-scoped, matching the unique index the device's `crypto.randomUUID()`
 * keys are stored under.
 */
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

/**
 * Whether a stored event with this `clientEventId` is the very operation being
 * replayed. A duplicate acknowledgement is a promise that the device's tap is
 * on the trail, so an id reused for another seat or for the opposite statement
 * (an undo carrying its arrival's id) is a conflict, never a duplicate.
 */
function sameArrivalOperation(
  applied: { bookingId: string; status: "arrived" | "cleared" },
  bookingId: string,
  status: "arrived" | "cleared",
): boolean {
  return applied.bookingId === bookingId && applied.status === status;
}

/**
 * The two orderings an offline arrival is subject to, shared by both writers
 * so the check-in half and the undo half cannot answer them differently.
 *
 * - **Newest wins.** A tap recorded before the statement already standing is
 *   refused. It is a plain timestamp comparison and it is deliberately strict
 *   (`>`, not `>=`), so a device's own batch of taps sharing one millisecond
 *   still applies in queue order.
 * - **A retraction is a compare-and-set.** An undo names the arrival it takes
 *   back, and applies only while that arrival is still the newest statement
 *   here (ADR 20260815-an-offline-retraction-names-its-target, reproduced at
 *   the counter). The timestamp comparison alone cannot do this job: a
 *   retraction is stamped at tap time, so one tapped now beats everything
 *   recorded before now — including a desk that checked the diver back in five
 *   minutes ago because they were standing there. Refusing is the safe
 *   direction: the diver stays checked in, which is a statement a human made
 *   about somebody they could see.
 *
 * An undo that names nothing keeps the old newest-wins-only behaviour, as roll
 * call's does at departure: an event with no `retractsClientEventId` was
 * queued by a build that predates the field, on a phone in a dry bag, and
 * refusing it would discard a correction a staffer really made. (Roll call refuses one after a
 * dive, where a `cleared` reaches back to another meeting day, an arrival carries no missing-diver
 * alarm.)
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
 * **A queued tap is about the seat and the morning the tablet saw**. Two facts the device could not
 * know when it tapped, both read from
 * the seat now:
 *
 * - The seat was claimed after the tablet saved its copy. A claim re-points a
 *   held seat at the claimant (`claimSeatRecord`), so the tap would put
 *   "checked in" on a person the desk never saw. The live path asks the same
 *   question of the trail (`seatSeenAtDesk`); a queue has no such trail yet.
 * - The departure no longer sails in the window the tap was made in
 *   (`arrivalsWindow` at the tap's own instant): it was moved to another day,
 *   and the tap says nothing about that morning.
 *
 * - The seat began a new life after the tablet saved its copy
 *   (`bookings.seat_reopened_at`): it was removed and restored, rebooked,
 *   moved away and back, its departure moved to another day, or a held seat
 *   was re-pointed at another person by an identity repoint or split. The tap
 *   was about the seat's earlier life, or about somebody else.
 *
 * A snapshot carries no person id by design (the 14-day dock allow-list), so
 * the seat's own stamps stand in for "the person the tablet saw".
 *
 * Both refuse as `snapshot_invalid`, the word the departure check beside it
 * already uses for "this copy was about something that has changed". Offline
 * only; the live path re-reads the roster.
 */
function offlineTapAboutAnotherSeatOrDay(
  booking: { claimedAt: Date | null; seatReopenedAt: Date | null; tripStartsAt: Date },
  input: { occurredAt?: Date; offlineSnapshotSavedAt?: Date },
): boolean {
  // `savedAt` is the tablet's clock, which the sync lets run up to the skew
  // ahead of ours: a copy counts as saved after a change only when it was
  // saved more than that after it, so a fast tablet cannot slip a tap from a
  // copy older than the change past this check. A slow one may see a fresh
  // tap refused, and the desk taps again live.
  for (const changedAt of [booking.claimedAt, booking.seatReopenedAt]) {
    if (
      changedAt &&
      (!input.offlineSnapshotSavedAt ||
        changedAt.getTime() > input.offlineSnapshotSavedAt.getTime() - OFFLINE_EVENT_SKEW_MS)
    ) {
      return true;
    }
  }
  // The sync schema requires the instant; a direct caller that omits it skips the window.
  if (!input.occurredAt) return false;
  const window = arrivalsWindow(input.occurredAt);
  return booking.tripStartsAt < window.from || booking.tripStartsAt > window.to;
}

/**
 * Record a counter check-in atomically. A successful check-in is not boarding:
 * the manifest still performs its own departure-time readiness gate. This
 * mutation only closes the arrival queue and leaves an activity trail.
 */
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
  // A device clock ahead of the server's must not outrank a live tap made
  // after it: the trail is read newest first, so a stored instant is never
  // later than the moment it reached us.
  const occurredAt = offlineEventInstant(input.occurredAt, now);
  return db.transaction(async (tx) => {
    // The counter actor is durably recorded in the check-in activity trail.
    const recordedBy = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
    if (!recordedBy) return { ok: false, reason: "staff_not_found" };

    const seat = await lockSeat(tx, input);
    if (!seat) return { ok: false, reason: "not_found" };
    const tripId = seat.departureId;
    // A queued tap was about the departure the device was reading; on a seat
    // since moved it says nothing about the new one.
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
    // Asked before anything else this transaction could repeat: a retried sync
    // must not re-run readiness, re-stamp the trail, or tell the crew a second
    // person arrived.
    if (source === "offline" && input.clientEventId) {
      const applied = await appliedArrivalEvent(tx, input.shopId, input.clientEventId);
      if (applied) {
        if (!sameArrivalOperation(applied, booking.id, "arrived")) {
          return { ok: false, reason: "snapshot_invalid" };
        }
        return { ok: true, bookingId: booking.id, personName: booking.personName, duplicate: true };
      }
    }
    // The trail is the only record of an arrival, so it is the
    // one asked whether this tap changes anything. Read under the seat's lock:
    // a second device greeting the same diver waits here and then finds them
    // already seen.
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
      // An arrival states something rather than taking something back, so the
      // only ordering it can fail is newest-wins; the compare-and-set belongs
      // to the undo.
      if (refusal) return { ok: false, reason: "newer_event_exists" };
    }

    // **Live readiness, re-read now, on both doors.** This is what an offline
    // queue buys nobody a way around: a diver whose card expired or whose
    // refund landed while the tablet was out of signal is refused here, hours
    // after the tap, exactly as they would have been at the desk.
    const readiness = await getBookingReadiness(tx as DbExecutor, input.shopId, booking.id);
    if (readiness?.status !== "ready") {
      return {
        ok: false,
        reason: "not_ready",
        blockers: readiness?.blockers,
        tripId: booking.tripId,
      };
    }

    // The seat word is not touched: arrival is not a seat status. An arrived
    // diver is no longer late (J3), so that statement
    // clears with the tap and an undo does not bring back a "running late"
    // from this morning.
    const [updated] = await tx
      .update(bookings)
      .set({ runningLateAt: null })
      .where(and(eq(bookings.id, booking.id), eq(bookings.status, "booked")))
      .returning({ id: bookings.id });
    if (!updated) return { ok: false, reason: "not_bookable" };

    // **The arrival itself**, and the only record of it: every reader of
    // "checked in" reads this trail (`seatCheckedIn`). It is also what makes an
    // offline queue possible at all: the two orderings above have nothing to
    // compare against unless every tap — live ones included — leaves a row here.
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
    // One line, read twice: the trail's "checked
    // in", and the crew walking to the boat reading "Ada Lindqvist has checked
    // in." on the manifest's catch-up strip ("did anyone tell them?"). Inside
    // this transaction, so a check-in whose handoff line silently failed to
    // write — the failure D27 exists about — cannot commit. The subject is
    // what the strip names, live. `undoCheckInBooking` writes nothing — an undo
    // is not news, and the strip drops the line once the seat is not checked in.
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

/**
 * Clear a counter check-in — the re-tap half of the queue's one-tap row
 * (design principle 7: a high-frequency toggle gets re-tap undo, never a
 * blocking confirm). The correction is its own activity-trail event, the same
 * rule roll call follows: the trail keeps both taps, never deletes one.
 *
 * This only reopens the arrival queue. It never touches the manifest — a
 * boarding recorded at roll call stands on its own record, exactly as a
 * check-in never implied boarding in the first place.
 */
export async function undoCheckInBooking(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    recordedByPersonId: string;
    now?: Date;
    /**
     * The arrival this undo takes back, by the `clientEventId` the device
     * minted for it — what makes an offline retraction a compare-and-set
     * rather than a blind newest-wins write. Absent on a live tap, where the
     * staffer is looking at the row.
     */
    retractsClientEventId?: string;
  } & ArrivalOfflineInput,
): Promise<UndoCheckInOutcome> {
  const now = input.now ?? nowDate();
  const source = input.source ?? "live";
  // A device clock ahead of the server's must not outrank a live tap made
  // after it: the trail is read newest first, so a stored instant is never
  // later than the moment it reached us.
  const occurredAt = offlineEventInstant(input.occurredAt, now);
  return db.transaction(async (tx) => {
    // The undo actor is durably recorded alongside the check-in reversal.
    const recordedBy = await requireActiveStaffId(tx, input.shopId, input.recordedByPersonId);
    if (!recordedBy) return { ok: false, reason: "staff_not_found" };

    const seat = await lockSeat(tx, input);
    if (!seat) return { ok: false, reason: "not_found" };
    const tripId = seat.departureId;
    // A queued tap was about the departure the device was reading; on a seat
    // since moved it says nothing about the new one.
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
    // A released or cancelled seat is not checked in, whatever its trail
    // still says: the desk's later word about the seat outranks the sighting
    // it released, and an undo here would write a `cleared` row the restore
    // of that seat would then read.
    if (booking.status !== "booked") return { ok: false, reason: "not_checked_in" };
    const newest = await newestArrivalEvent(tx, booking, input.shopId);
    // A double-tap of the undo (two devices, a stale tab) finds the work
    // already done — same idempotence contract as checkInBooking. It sits
    // ahead of the compare-and-set deliberately: the device asked for this
    // seat to be off the arrival queue and it already is, so there is nothing
    // for a refusal to protect. The case the compare-and-set exists for lands
    // below it, on a seat that is checked in again.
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
      // **Aboard outranks the desk.** A tablet that lost signal at 07:40 can
      // queue "this diver never turned up" and sync it at 11:00, by which time
      // the rail has recorded them onto the boat. Applied blindly that puts a
      // diver who is on a reef back on the counter's "still to come" list, and
      // somebody rings a phone in a dry bag.
      //
      // Same shape as the compare-and-set above it, and the same justification:
      // a statement a device made hours ago in ignorance may not overturn a
      // stronger, later one. Deliberately **offline only** — a staffer undoing
      // a live check-in is looking at the person, and the live counter keeps
      // that power exactly as it has it today.
      //
      // A read, never a write: this asks roll call a question and cannot record
      // anything there, so the invariant that no arrival path reaches
      // `roll_call_events` is untouched (ADR
      // 20260907-the-counter-survives-offline).
      if (
        (await departureRollCallForBooking(tx, input.shopId, booking.tripId, booking.id)) ===
        "boarded"
      ) {
        return { ok: false, reason: "boarded" };
      }
    }

    // The retraction is the `cleared` row alone; the seat word never said
    // "arrived", so there is nothing on `bookings` to put back.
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
