import { and, asc, count, eq, isNull, max, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { arrivalTrailHighWater } from "@/db/boarding/arrival-provenance";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { nextOfflineGeneration } from "@/db/boarding/offline-generation";
import { recordedRollCallRows } from "@/db/boarding/roll-call-history";
import { realignTripLinkExpiry } from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { clearCrewAwayAcknowledgements } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { flushUrgentCrewNotices, recordCrewTimeMoved } from "@/db/crew-and-boats/crew-notices";
import { recordShopActivityWithin } from "@/db/day/shop-activity";
import { rewindowTripGearReservations } from "@/db/gear/gear";
import { rearmTripReminders } from "@/db/messages/reminder-rearm";
import { recordDeskLine } from "@/db/platform/operations";
import { asBoolean, asText } from "@/db/platform/sql-values";
import {
  captureDepartureBoatSafety,
  departureBoatSafetySnapshot,
  rebindDepartureBoatSafetyTime,
} from "@/db/safety/boat-safety";
import {
  correctFlySafeForTripChange,
  type FlySafeCorrectionOutcome,
} from "@/db/safety/fly-safe-correction";
import type { Trip } from "@/db/schema";
import {
  boats,
  bookings,
  executedDives,
  rollCallEventsBothSubjects,
  shops,
  tripDives,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import { maxRecordedDiveNumber } from "@/lib/boarding/manifests";
import { tripReservationWindow } from "@/lib/gear/gear";
import { log } from "@/lib/platform/log";
import { firstRow } from "@/lib/platform/must-exist";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { tripArrivalSnapshot, tripChangeSnapshotsEqual } from "@/lib/trips/trip-change-events";
import { meetingDayWindows, rollCallDayOf, rollCallDayStarts } from "@/lib/trips/trip-days";
import { remainingTripDefaults } from "@/lib/trips/trip-defaults";
import type { TripDiveMode } from "@/lib/trips/trip-details";
import { tripSiteList, tripSiteListChanged } from "@/lib/trips/trip-revision";
import { hasSailed } from "@/lib/trips/trips";
import {
  recordSiteRunChange,
  recordTripChangeEvent,
  tripSiteRunSnapshot,
} from "./trip-change-events";
import { tripDetailsAreEditable } from "./trip-editability";
import { rememberUnnotifiedTripStart } from "./trip-reschedule-marker";
import { lockTripRevisionNotificationFence } from "./trip-revision-notification-fence";
import {
  normalizedDiveCount,
  normalizedDiveDrafts,
  replaceTripDives,
  type TripDiveDraft,
  type TripScheduleDayInput,
  validateDiveSites,
} from "./trips-create";
import { firstYardDayOn, seatHeld } from "./trips-queries";

/**
 * One departure's own record: read it, edit its details, its dives, its
 * conditions, its status, its meeting windows.
 *
 * Everything here is scoped by `shopId` in the query itself — staff pages must
 * never cross tenants. The edits fail closed with a typed reason rather than
 * silently discarding data: capacity can never drop below the party already on
 * the manifest, and planned dives can never drop below a dive number staff have
 * recorded a roll call against (CR-006).
 */

export type TripPatch = {
  title: string;
  description?: string | null;
  /** Where this departure meets, when it isn't the shop's own front door. */
  meetingPointLabel?: string | null;
  meetingPointAddress?: string | null;
  arrivalLandmark?: string | null;
  arrivalParkingNote?: string | null;
  arrivalTransitNote?: string | null;
  arrivalLookFor?: string | null;
  arrivalFirstInteraction?: string | null;
  arrivalPhotoUrl?: string | null;
  /** The staffer who authored a material public change, when known. */
  changeActorPersonId?: string | null;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  plannedDives: number;
  dives?: TripDiveDraft[];
  priceCents?: number | null;
  depositCents?: number | null;
  cancellationWindowHours?: number | null;
  minimumBookings?: number | null;
  minimumDecisionHours?: number | null;
  /**
   * The trip's meeting days, replaced wholesale. Omit to leave the existing
   * rows alone; pass them whenever `startsAt`/`endsAt` move, because a day row
   * that still points at last week's dates is what the manifest, the crew
   * double-booking check, and the trip page's meeting-day list all read.
   */
  scheduleDays?: TripScheduleDayInput[];
  /**
   * The hull, the mode and whether the departure is on public sale — all three
   * `undefined` when the caller is not changing them, so a form that does not
   * carry a field cannot write a default over the shop's own answer.
   *
   * They are writable after creation: otherwise the
   * commonest real edit — "the boat that was going to run this is in for
   * service, move it to the other hull" — impossible, with no
   * delete-and-recreate available because `deleteTrip` refuses a departure
   * carrying bookings.
   */
  diveMode?: TripDiveMode;
  boatId?: string | null;
  /**
   * The shop's own word for this kind of day (ADR
   * 20260904-reef-all-the-way-down, decision 2). `null` clears it, `undefined`
   * leaves it alone. Tenancy is checked by the caller against
   * `getTripLens`, the same way the hull above is checked.
   */
  lensId?: string | null;
  isPrivate?: boolean;
  /** The shop's own divemaster target stops applying to this departure. */
  selfGuided?: boolean;
  /** The dives went past no-decompression limits, so the recap says nothing about flying (H-20260916-may-diveday-assert-about). */
  exceedsNoDecoLimits?: boolean;
  /** Lunch is served aboard, so the Day-of form asks for a lunch preference. */
  lunchAboard?: boolean;
  /**
   * The wetsuit the boat is running today, in whole millimetres. `null` clears it, `undefined`
   * leaves it alone.
   */
  wetsuitThicknessMm?: number | null;
};

export type UpdateTripOutcome =
  | {
      ok: true;
      trip: Trip;
      /**
       * Whether the departure instant changed: the edit moved the boat. The
       * caller writes the activity log's "moved the departure" line on it,
       * the same line the schedule builder's move writes.
       */
      startMoved: boolean;
      /**
       * The fly-safe corrections this save sent, present whenever the
       * departure is marked as decompression diving after it; `"failed"` when
       * sending threw. The save stands either way: what is owed is kept owed
       * and the next save tries again.
       */
      flySafe?: FlySafeCorrectionOutcome | "failed";
    }
  | { ok: false; reason: "invalid" | "not_found" | "finished" | "stale_safety_record" }
  | { ok: false; reason: "capacity_below_booked"; detail: { bookedCount: number } }
  | { ok: false; reason: "boat_not_found" }
  | { ok: false; reason: "capacity_above_certificate"; detail: { limit: number } }
  | { ok: false; reason: "planned_dives_below_history"; detail: { recordedDiveCount: number } }
  | { ok: false; reason: "meeting_day_has_roll_call"; detail: { dayNumber: number } }
  /** The hull is in the yard on `on`, the first day the edited departure would hold it. */
  | { ok: false; reason: "boat_out_of_service"; on: CalendarDate };

/**
 * Edits a trip's own details/schedule/dives. Locks the trip row (mirroring
 * the booking-creation lock in `createBookingRecord`) so a concurrent
 * booking can't land between the active-booking count read and this
 * update — capacity can never end up below the party actually on the
 * manifest, and planned dives can never drop below a dive number staff have
 * already recorded a roll call against (CR-006). Both invariants fail
 * closed with a typed reason instead of silently discarding data.
 */
/**
 * What a saved edit's new times move with it, under the same trip lock: the
 * boat's safety record follows a new start, and the departure's live booking
 * links follow a new end.
 */
async function followScheduleEdit(
  tx: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    before: Pick<Trip, "startsAt" | "endsAt">;
    after: Pick<Trip, "startsAt" | "endsAt">;
    now: Date;
  },
): Promise<void> {
  const { shopId, tripId, before, after, now } = input;
  const startMoved = after.startsAt.getTime() !== before.startsAt.getTime();
  const endMoved = after.endsAt.getTime() !== before.endsAt.getTime();
  if (startMoved) {
    await rebindDepartureBoatSafetyTime(tx, input);
  }
  if (endMoved) {
    await realignTripLinkExpiry(tx, { shopId, tripId, endsAt: after.endsAt, now });
  }
  if (!startMoved && !endMoved) return;
  const timeZone = await shopTimeZone(tx, shopId);
  if (startMoved && !sameShopDay(before.startsAt, after.startsAt, timeZone)) {
    await forgetCheckInsForTheOldDay(tx, { shopId, tripId, now });
  }
  await rewindowTripGearReservations(tx, {
    shopId,
    tripId,
    window: tripReservationWindow(after, timeZone),
  });
}

function sameShopDay(a: Date, b: Date, timeZone: string): boolean {
  return calendarDateInTimezone(a, timeZone) === calendarDateInTimezone(b, timeZone);
}

async function forgetCheckInsForTheOldDay(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; now: Date },
): Promise<void> {
  await tx
    .update(bookings)
    .set({
      arrivalTrailAfterSeq: arrivalTrailHighWater,
      seatReopenedAt: input.now,
      runningLateAt: null,
    })
    .where(and(eq(bookings.tripId, input.tripId), eq(bookings.shopId, input.shopId)));
}

/** Replaces a departure's meeting days; `true` when any day's window changed. */
async function replaceScheduleDays(
  tx: DbExecutor,
  tripId: string,
  after: readonly { startsAt: Date; endsAt: Date }[],
): Promise<boolean> {
  const before = await tx
    .select({
      dayNumber: tripScheduleDays.dayNumber,
      startsAt: tripScheduleDays.startsAt,
      endsAt: tripScheduleDays.endsAt,
      startsAtMicros:
        sql`((extract(epoch from ${tripScheduleDays.startsAt}) * 1000000)::bigint)::text`.mapWith(
          asText,
        ),
      endsAtMicros:
        sql`((extract(epoch from ${tripScheduleDays.endsAt}) * 1000000)::bigint)::text`.mapWith(
          asText,
        ),
    })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, tripId))
    .orderBy(asc(tripScheduleDays.dayNumber))
    .for("update");
  const changed =
    before.length !== after.length ||
    before.some((day, index) => {
      const next = after[index];
      return (
        !next ||
        day.startsAtMicros !== String(BigInt(next.startsAt.getTime()) * 1000n) ||
        day.endsAtMicros !== String(BigInt(next.endsAt.getTime()) * 1000n)
      );
    });
  // Keep the existing normalization of any non-consecutive stored day numbers.
  if (after.length > 0 && !changed && before.every((day, index) => day.dayNumber === index + 1)) {
    return false;
  }
  await tx.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, tripId));
  await tx
    .insert(tripScheduleDays)
    .values(after.map((day, index) => ({ tripId, ...day, dayNumber: index + 1 })));
  return changed;
}

/** {@link movedCountedMeetingDay} against the stored days, as `editTrip`'s refusal. */
async function countedMeetingDayMoved(
  tx: DbExecutor,
  trip: { startsAt: Date; endsAt: Date },
  tripId: string,
  patch: { scheduleDays?: readonly { startsAt: Date; endsAt: Date }[] },
  marks: readonly { occurredAt: Date }[],
) {
  if (!patch.scheduleDays) return null;
  const current = await tx
    .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, tripId))
    .orderBy(asc(tripScheduleDays.dayNumber));
  const dayNumber = movedCountedMeetingDay(
    meetingDayWindows(trip, current),
    patch.scheduleDays,
    marks.map((row) => row.occurredAt),
  );
  return dayNumber === null
    ? null
    : ({ ok: false, reason: "meeting_day_has_roll_call", detail: { dayNumber } } as const);
}

/**
 * **The first counted meeting day an edit would move or remove**, 1-based, or `null`. A roll-call
 * result belongs to the meeting day
 * it was taken on (`rollCallDayOf`), so an edit may not change the window of
 * a day with a result on it, drop that day, or file any result under another
 * day. A one-day trip's own times are not meeting days and stay editable.
 */
function movedCountedMeetingDay(
  before: readonly { startsAt: Date; endsAt: Date }[],
  after: readonly { startsAt: Date; endsAt: Date }[],
  marks: readonly Date[],
): number | null {
  if (marks.length === 0 || (before.length <= 1 && after.length <= 1)) return null;
  const beforeStarts = rollCallDayStarts(before);
  const afterStarts = rollCallDayStarts(after);
  let moved: number | null = null;
  for (const at of marks) {
    const day = rollCallDayOf(beforeStarts, at);
    const was = before[day];
    const now = after[day];
    const same =
      was !== undefined &&
      now !== undefined &&
      was.startsAt.getTime() === now.startsAt.getTime() &&
      was.endsAt.getTime() === now.endsAt.getTime() &&
      rollCallDayOf(afterStarts, at) === day;
    if (!same && (moved === null || day + 1 < moved)) moved = day + 1;
  }
  return moved;
}

/** An integer column's new value, or null on a rehearsal (ADR 20261012-rehearsal-departures). */
function unlessRehearsal(value: number | null) {
  return sql`case when ${tripsWithDeleted.isRehearsal} then null else ${value}::integer end`;
}

export async function editTrip(
  db: AppDb,
  shopId: string,
  tripId: string,
  patch: TripPatch,
  options: { captureRescheduleStart?: boolean } = {},
): Promise<UpdateTripOutcome> {
  return updateTripRecord(
    db,
    shopId,
    tripId,
    patch,
    false,
    options.captureRescheduleStart === true,
  );
}

/** A section save preserves omitted facts from the current locked row, never a client snapshot. */
export async function editTripSection(
  db: AppDb,
  shopId: string,
  tripId: string,
  patch: Partial<TripPatch>,
  options: { captureRescheduleStart?: boolean; expectedExceedsNoDecoLimits?: boolean } = {},
): Promise<UpdateTripOutcome> {
  return updateTripRecord(
    db,
    shopId,
    tripId,
    patch,
    true,
    options.captureRescheduleStart === true,
    options.expectedExceedsNoDecoLimits,
  );
}

function patchAtTripLock(
  existing: Pick<
    Trip,
    | "title"
    | "startsAt"
    | "endsAt"
    | "capacity"
    | "plannedDives"
    | "description"
    | "meetingPointLabel"
    | "meetingPointAddress"
    | "priceCents"
    | "depositCents"
    | "cancellationWindowHours"
    | "minimumBookings"
    | "minimumDecisionHours"
  >,
  requested: Partial<TripPatch>,
  scoped: boolean,
): TripPatch {
  return {
    title: existing.title,
    startsAt: existing.startsAt,
    endsAt: existing.endsAt,
    capacity: existing.capacity,
    plannedDives: existing.plannedDives,
    ...(scoped
      ? {
          description: existing.description,
          meetingPointLabel: existing.meetingPointLabel,
          meetingPointAddress: existing.meetingPointAddress,
          priceCents: existing.priceCents,
          depositCents: existing.depositCents,
          cancellationWindowHours: existing.cancellationWindowHours,
          minimumBookings: existing.minimumBookings,
          minimumDecisionHours: existing.minimumDecisionHours,
        }
      : {}),
    ...requested,
  };
}

/**
 * **A hull in the yard sails nothing**:
 * the first yard day an edit would sail into, or null. Asked only of an edit
 * that changes the hull or the days, under the window's share lock in the
 * edit's own transaction, so a window saved mid-save makes the save wait and
 * then refuse. A title, a meeting point or a self-guided toggle on a departure
 * whose hull went to the yard later changes neither, and is saved.
 */
async function yardDayAfterEdit(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
  existing: Pick<Trip, "boatId" | "diveMode" | "startsAt">,
  requested: Partial<TripPatch>,
  patch: TripPatch,
): Promise<CalendarDate | null> {
  const nextMode = patch.diveMode ?? existing.diveMode;
  const nextBoatId =
    nextMode === "boat" ? (patch.boatId === undefined ? existing.boatId : patch.boatId) : null;
  const movesHull = nextBoatId !== existing.boatId || nextMode !== existing.diveMode;
  const movesDays =
    requested.scheduleDays !== undefined ||
    patch.startsAt.getTime() !== existing.startsAt.getTime();
  if (!nextBoatId || !(movesHull || movesDays)) return null;
  return firstYardDayOn(
    tx,
    shopId,
    nextBoatId,
    await legsAfterEdit(tx, tripId, patch),
    await shopTimeZone(tx, shopId),
  );
}

/**
 * The meeting days a departure will hold its hull on after this edit: the
 * patch's own when it names them, else the stored rows, else its one window.
 */
async function legsAfterEdit(tx: DbExecutor, tripId: string, patch: TripPatch) {
  if (patch.scheduleDays?.length) return patch.scheduleDays;
  const stored = await tx
    .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, tripId));
  return stored.length > 0 ? stored : [patch];
}

async function shopTimeZone(tx: DbExecutor, shopId: string) {
  const [shop] = await tx
    .select({ timeZone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!shop) throw new Error("shopTimeZone: the departure's shop is missing");
  return shop.timeZone;
}

/** Lock and read the departure definition before evaluating any stale form or edit policy. */
async function lockTripForDefinitionEdit(tx: DbExecutor, shopId: string, tripId: string) {
  const [existing] = await tx
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      description: tripsWithDeleted.description,
      capacity: tripsWithDeleted.capacity,
      plannedDives: tripsWithDeleted.plannedDives,
      exceedsNoDecoLimits: tripsWithDeleted.exceedsNoDecoLimits,
      priceCents: tripsWithDeleted.priceCents,
      depositCents: tripsWithDeleted.depositCents,
      lensId: tripsWithDeleted.lensId,
      shopDefaultFields: tripsWithDeleted.shopDefaultFields,
      cancellationWindowHours: tripsWithDeleted.cancellationWindowHours,
      minimumBookings: tripsWithDeleted.minimumBookings,
      minimumDecisionHours: tripsWithDeleted.minimumDecisionHours,
      courseId: tripsWithDeleted.courseId,
      boatId: tripsWithDeleted.boatId,
      diveMode: tripsWithDeleted.diveMode,
      // Both read for the revision rule below: the two facts a
      // calendar client re-alerts on are when the boat leaves and where it
      // goes, so both have to be compared against what the patch asks for.
      startsAt: tripsWithDeleted.startsAt,
      startsAtMicros:
        sql`((extract(epoch from ${tripsWithDeleted.startsAt}) * 1000000)::bigint)::text`.mapWith(
          asText,
        ),
      // Read so a moved start time is told to the crew of a running
      // departure only.
      status: tripsWithDeleted.status,
      // Read so a changed return time files the activity line too.
      endsAt: tripsWithDeleted.endsAt,
      endsAtMicros:
        sql`((extract(epoch from ${tripsWithDeleted.endsAt}) * 1000000)::bigint)::text`.mapWith(
          asText,
        ),
      meetingPointLabel: tripsWithDeleted.meetingPointLabel,
      meetingPointAddress: tripsWithDeleted.meetingPointAddress,
      arrivalLandmark: tripsWithDeleted.arrivalLandmark,
      arrivalParkingNote: tripsWithDeleted.arrivalParkingNote,
      arrivalTransitNote: tripsWithDeleted.arrivalTransitNote,
      arrivalLookFor: tripsWithDeleted.arrivalLookFor,
      arrivalFirstInteraction: tripsWithDeleted.arrivalFirstInteraction,
      arrivalPhotoUrl: tripsWithDeleted.arrivalPhotoUrl,
    })
    .from(tripsWithDeleted)
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .limit(1)
    .for("update");
  return existing ?? null;
}

async function updateTripRecord(
  db: AppDb,
  shopId: string,
  tripId: string,
  requested: Partial<TripPatch>,
  scoped: boolean,
  captureRescheduleStart: boolean,
  expectedSafetyValue?: boolean,
): Promise<UpdateTripOutcome> {
  let timeMoved = false;
  let timesChanged = false;
  const outcome = await db.transaction(async (tx): Promise<UpdateTripOutcome> => {
    // Match the send path's lock order: a reschedule dispatch owns the shared
    // fence while it uses the trip row. Take the exclusive fence before the
    // row lock so a writer waiting for an in-flight send never blocks that
    // send while holding the row it still needs.
    await lockTripRevisionNotificationFence(tx, shopId, tripId, "revision-write");
    const existing = await lockTripForDefinitionEdit(tx, shopId, tripId);
    if (!existing) return { ok: false, reason: "not_found" };
    const safetyEvidenceOnly =
      scoped &&
      typeof requested.exceedsNoDecoLimits === "boolean" &&
      Object.entries(requested).every(
        ([field, value]) =>
          value === undefined || field === "exceedsNoDecoLimits" || field === "changeActorPersonId",
      );
    if (
      safetyEvidenceOnly &&
      expectedSafetyValue !== undefined &&
      existing.exceedsNoDecoLimits !== expectedSafetyValue
    )
      return { ok: false, reason: "stale_safety_record" };
    if (
      !(safetyEvidenceOnly && expectedSafetyValue !== undefined) &&
      !(await tripDetailsAreEditable(tx, shopId, tripId))
    )
      return { ok: false, reason: "finished" };
    const patch = patchAtTripLock(existing, requested, scoped);
    const plannedDives = normalizedDiveCount(patch.plannedDives, existing.courseId !== null);
    if (!plannedDives) return { ok: false, reason: "invalid" };

    // `seatHeld`, the same predicate `getTripWithBooked` above shows the
    // staffer and `createBookingRecord` enforces capacity with. Counting every
    // non-cancelled row instead made this floor argue with the page that opened
    // it: the trip read "3 booked", capacity 3 was refused as "below the 4
    // divers already booked", and the fourth was a seat the desk had already
    // released — one nothing on screen showed and nobody could cancel
    const { bookedCount } = firstRow(
      await tx
        .select({ bookedCount: count() })
        .from(bookings)
        .where(and(eq(bookings.tripId, tripId), seatHeld)),
      "the count of held seats",
    );
    if (patch.capacity < bookedCount) {
      return { ok: false, reason: "capacity_below_booked", detail: { bookedCount } };
    }

    // Divers and crew alike (`recordedRollCallRows`): a crew member counted
    // after a dive is history this edit may not orphan either.
    const checkpointRows = await recordedRollCallRows(tx, shopId, [tripId]);
    const [executed] = await tx
      .select({ lastDive: max(executedDives.diveNumber) })
      .from(executedDives)
      .where(
        and(
          eq(executedDives.shopId, shopId),
          eq(executedDives.tripId, tripId),
          isNull(executedDives.deletedAt),
        ),
      );
    const recordedDiveCount = Math.max(
      maxRecordedDiveNumber(checkpointRows),
      executed?.lastDive ?? 0,
    );
    if (plannedDives < recordedDiveCount) {
      return { ok: false, reason: "planned_dives_below_history", detail: { recordedDiveCount } };
    }
    const movedDay = await countedMeetingDayMoved(tx, existing, tripId, patch, checkpointRows);
    if (movedDay) return movedDay;

    const drafts = patch.dives ? normalizedDiveDrafts(plannedDives, patch.dives) : undefined;
    if (drafts && !(await validateDiveSites(tx, shopId, drafts))) {
      return { ok: false, reason: "invalid" };
    }
    // The same tenant rule creating a departure applies: a hull named on an
    // edit has to be this shop's own live one, or this form becomes the
    // cross-tenant door `createTrip` closes. Written
    // here rather than imported because that PR is still open; once it lands
    // this is `validateBoat(tx, shopId, patch.boatId)` and the query goes.
    let replacementBoatName: string | null = null;
    if (patch.boatId !== undefined && patch.boatId !== null) {
      const [hull] = await tx
        .select({ id: boats.id, name: boats.name })
        .from(boats)
        .where(and(eq(boats.shopId, shopId), eq(boats.id, patch.boatId), isNull(boats.deletedAt)))
        .limit(1);
      if (!hull) return { ok: false, reason: "boat_not_found" };
      replacementBoatName = hull.name;
    }
    // Independent boat and booking saves must validate their combined result
    // under the same lock, even when the other editor changed after its page loaded.
    if (
      scoped &&
      (requested.capacity !== undefined ||
        requested.boatId !== undefined ||
        requested.diveMode !== undefined)
    ) {
      const nextMode = patch.diveMode ?? existing.diveMode;
      const nextBoatId = patch.boatId === undefined ? existing.boatId : patch.boatId;
      if (nextMode === "boat" && nextBoatId) {
        const [hull] = await tx
          .select({ certifiedPassengers: boats.certifiedPassengers })
          .from(boats)
          .where(and(eq(boats.shopId, shopId), eq(boats.id, nextBoatId), isNull(boats.deletedAt)))
          .limit(1);
        if (!hull) return { ok: false, reason: "boat_not_found" };
        if (hull.certifiedPassengers !== null && patch.capacity > hull.certifiedPassengers) {
          return {
            ok: false,
            reason: "capacity_above_certificate",
            detail: { limit: hull.certifiedPassengers },
          };
        }
      }
    }
    const yardDay = await yardDayAfterEdit(tx, shopId, tripId, existing, requested, patch);
    if (yardDay) return { ok: false, reason: "boat_out_of_service", on: yardDay };
    const changedAt = nowDate();
    const beforeArrival = tripArrivalSnapshot(existing);

    // **Does this edit move the calendar?** `trips.revision` is
    // published as RFC 5545 `SEQUENCE`, so it has to rise for the two facts a
    // subscribed client must re-alert on — the departure instant and the list
    // of sites the day visits — and for nothing else. A title, a price, a
    // capacity and a meeting-point note all leave it alone; the rule itself is
    // `src/lib/trips/trip-revision.ts`, with no database in it.
    //
    // Read sequentially rather than fanned out: this is inside a transaction,
    // which is one checked-out client (`scripts/check-db-concurrency.mjs`).
    const existingDives = await tx
      .select({ diveNumber: tripDives.diveNumber, diveSiteId: tripDives.diveSiteId })
      .from(tripDives)
      .where(eq(tripDives.tripId, tripId));
    const beforeSites = tripSiteList(existingDives);
    // A patch with no `dives` leaves the plan exactly as it was, so its "after"
    // is its "before" — the dive rows are only replaced when `drafts` exists.
    const afterSites = drafts ? tripSiteList(drafts) : beforeSites;
    const startMoved = patch.startsAt.getTime() !== existing.startsAt.getTime();
    const sitesMoved = tripSiteListChanged(beforeSites, afterSites);

    const [trip] = await tx
      .update(tripsWithDeleted)
      .set({
        shopDefaultFields: remainingTripDefaults(existing.shopDefaultFields, existing, requested),
        title: patch.title,
        description: patch.description ?? null,
        meetingPointLabel: patch.meetingPointLabel ?? null,
        meetingPointAddress: patch.meetingPointAddress ?? null,
        ...(patch.arrivalLandmark === undefined ? {} : { arrivalLandmark: patch.arrivalLandmark }),
        ...(patch.arrivalParkingNote === undefined
          ? {}
          : { arrivalParkingNote: patch.arrivalParkingNote }),
        ...(patch.arrivalTransitNote === undefined
          ? {}
          : { arrivalTransitNote: patch.arrivalTransitNote }),
        ...(patch.arrivalLookFor === undefined ? {} : { arrivalLookFor: patch.arrivalLookFor }),
        ...(patch.arrivalFirstInteraction === undefined
          ? {}
          : { arrivalFirstInteraction: patch.arrivalFirstInteraction }),
        ...(patch.arrivalPhotoUrl === undefined ? {} : { arrivalPhotoUrl: patch.arrivalPhotoUrl }),
        startsAt: patch.startsAt,
        endsAt: patch.endsAt,
        capacity: patch.capacity,
        // **A rehearsal keeps no price, deposit or minimum** (ADR
        // 20261012-rehearsal-departures), whatever the details form posts: the
        // same coercion `insertTripInstance` applies at creation, held here in
        // SQL against the row's own flag so no edit can make one chargeable.
        priceCents: unlessRehearsal(patch.priceCents ?? null),
        depositCents: unlessRehearsal(patch.depositCents ?? null),
        cancellationWindowHours: unlessRehearsal(patch.cancellationWindowHours ?? null),
        minimumBookings: unlessRehearsal(patch.minimumBookings ?? null),
        minimumDecisionHours: unlessRehearsal(
          patch.minimumBookings ? (patch.minimumDecisionHours ?? null) : null,
        ),
        plannedDives,
        // Each omitted rather than defaulted: a caller that did not send the
        // field is not asking for a change.
        ...(patch.diveMode === undefined ? {} : { diveMode: patch.diveMode }),
        ...(patch.boatId === undefined ? {} : { boatId: patch.boatId }),
        ...(patch.lensId === undefined ? {} : { lensId: patch.lensId }),
        // A rehearsal stays private (`trips_rehearsal_is_private`): unticking
        // Private on one is a no-op rather than a constraint error.
        ...(patch.isPrivate === undefined
          ? {}
          : {
              isPrivate: sql`(${tripsWithDeleted.isRehearsal} or ${patch.isPrivate})`,
            }),
        ...(patch.selfGuided === undefined
          ? {}
          : { selfGuided: existing.courseId ? false : patch.selfGuided }),
        ...(patch.exceedsNoDecoLimits === undefined
          ? {}
          : { exceedsNoDecoLimits: patch.exceedsNoDecoLimits }),
        ...(patch.lunchAboard === undefined ? {} : { lunchAboard: patch.lunchAboard }),
        ...(patch.wetsuitThicknessMm === undefined
          ? {}
          : { wetsuitThicknessMm: patch.wetsuitThicknessMm }),
      })
      .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
      .returning();
    if (!trip) return { ok: false, reason: "not_found" };
    await followScheduleEdit(tx, { shopId, tripId, before: existing, after: trip, now: changedAt });
    // The existing snapshot is mutable until sailing. Keep the replacement
    // hull under the same trip lock as the swap, without deleting evidence.
    // Clearing the boat retains its named record; the log labels the mismatch.
    if (patch.boatId !== undefined && patch.boatId !== existing.boatId) {
      const kept = await departureBoatSafetySnapshot(tx, shopId, tripId);
      let snapshot: "refreshed" | "kept" | "none" = kept ? "kept" : "none";
      if (kept && patch.boatId !== null && !hasSailed(existing.startsAt, changedAt)) {
        const captured = await captureDepartureBoatSafety(tx, shopId, tripId, changedAt);
        if (captured === "captured") snapshot = "refreshed";
      }
      if (patch.changeActorPersonId) {
        // Historical identity, including a hull the center has since deleted.
        const [previousBoat] = existing.boatId
          ? await tx
              .select({ name: boats.name })
              .from(boats)
              .where(and(eq(boats.shopId, shopId), eq(boats.id, existing.boatId)))
              .limit(1)
          : [];
        await recordShopActivityWithin(tx, {
          shopId,
          actorPersonId: patch.changeActorPersonId,
          write: {
            code: "departure_boat_changed",
            tripId,
            fromBoat: previousBoat?.name ?? null,
            toBoat: replacementBoatName,
            snapshot,
          },
        });
      }
    }
    if (drafts) await replaceTripDives(tx, shopId, tripId, drafts);
    // The diver's "What changed" says the day's sites moved, in
    // this transaction, so the ledger never disagrees with the dives it names.
    if (startMoved || sitesMoved) {
      await recordSiteRunChange(tx, {
        shopId,
        tripId,
        before: await tripSiteRunSnapshot(tx, shopId, beforeSites),
        after: await tripSiteRunSnapshot(tx, shopId, afterSites),
        actorPersonId: patch.changeActorPersonId,
        occurredAt: changedAt,
      });
    }
    const scheduleDaysMoved = patch.scheduleDays
      ? await replaceScheduleDays(tx, tripId, patch.scheduleDays)
      : false;
    if (captureRescheduleStart && startMoved) {
      await rememberUnnotifiedTripStart(tx, {
        shopId,
        tripId,
        previousStartsAt: existing.startsAt,
        now: changedAt,
      });
    }
    const afterArrival = tripArrivalSnapshot(trip);
    if (!tripChangeSnapshotsEqual(beforeArrival, afterArrival)) {
      await recordTripChangeEvent(tx, {
        shopId,
        tripId,
        kind: "meeting_point",
        source: "shop",
        beforeValue: beforeArrival,
        afterValue: afterArrival,
        actorPersonId: patch.changeActorPersonId,
        occurredAt: changedAt,
      });
      // The crew-facing twin of the line above, written in the same
      // transaction so the diver's ledger and the manifest's catch-up strip
      // cannot disagree about whether the dock moved. The diver's ledger is
      // publicly safe and the desk line is
      // staff-only, and this is the only fact written to both.
      await recordDeskLine(tx, {
        shopId,
        tripId,
        code: "desk_meeting_point",
        actorPersonId: patch.changeActorPersonId,
        occurredAt: changedAt,
      });
    }
    // The divers' reminders fire again for the new date.
    if (startMoved) await rearmTripReminders(tx, { shopId, tripId });
    // The crew hear a moved start time, the same notice the schedule
    // board's move records (`moveTrip`).
    if (existing.status === "scheduled" && startMoved) {
      await recordCrewTimeMoved(tx, {
        shopId,
        tripId,
        previousStartsAt: existing.startsAt,
        actorPersonId: patch.changeActorPersonId ?? null,
        now: changedAt,
      });
      timeMoved = true;
    }
    // The line the schedule builder's move files, for the same act made from
    // the departure's own form. Only when the times actually moved, in
    // this transaction, and in its own savepoint so the line can never undo the
    // edit.
    const timesMoved =
      existing.startsAt.getTime() !== patch.startsAt.getTime() ||
      existing.endsAt.getTime() !== patch.endsAt.getTime();
    const meetingTimesChanged =
      existing.startsAtMicros !== String(BigInt(patch.startsAt.getTime()) * 1000n) ||
      existing.endsAtMicros !== String(BigInt(patch.endsAt.getTime()) * 1000n);
    const boatChanged = patch.boatId !== undefined && patch.boatId !== existing.boatId;
    if (meetingTimesChanged || scheduleDaysMoved || boatChanged) {
      await tx
        .update(tripsWithDeleted)
        .set({
          offlineMeetingGeneration: sql`${nextOfflineGeneration(tripsWithDeleted.offlineMeetingGeneration)}`,
        })
        .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)));
    }
    timesChanged = timesMoved;
    // "Working it anyway" was said about the old days.
    if (timesMoved || scheduleDaysMoved) {
      await clearCrewAwayAcknowledgements(tx, { shopId, tripId });
    }
    if (timesMoved && patch.changeActorPersonId) {
      await recordShopActivityWithin(tx, {
        shopId,
        actorPersonId: patch.changeActorPersonId,
        write: { code: "departure_moved", tripId },
      });
    }
    return { ok: true, trip, startMoved };
  });
  // Late news goes now, not on the hour (`flushUrgentCrewNotices`).
  if (timeMoved) await flushUrgentCrewNotices(db, { shopId, tripIds: [tripId] });
  // Its manifest, and any charter whose training mark rests on its times.
  if (timesChanged) await publishManifestEvent(db, shopId, tripId);
  // A changed trip can invalidate another seat’s full-itinerary guidance.
  // Recheck after the commit so a send failure cannot undo the save.
  if (outcome.ok) {
    const flySafe = await flySafeCorrectionsAfterSave(db, shopId, tripId);
    if (
      outcome.trip.exceedsNoDecoLimits ||
      flySafe === "failed" ||
      flySafe.told > 0 ||
      flySafe.failed > 0
    )
      return { ...outcome, flySafe };
  }
  return outcome;
}

async function flySafeCorrectionsAfterSave(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<FlySafeCorrectionOutcome | "failed"> {
  try {
    return await correctFlySafeForTripChange(db, { shopId, tripId });
  } catch (error) {
    log("fly_safe.correction_failed", "error", {
      shopId,
      tripId,
      detail: error instanceof Error ? error.message : String(error),
    });
    return "failed";
  }
}

/** Whether anybody, diver or crew, has a roll-call or boarding event on this trip. */
export function rollCallStartedOn(tripId: SQLWrapper | string): SQL<boolean> {
  return sql`exists (select 1 from ${rollCallEventsBothSubjects} where ${rollCallEventsBothSubjects.tripId} = ${tripId})`.mapWith(
    asBoolean,
  );
}
