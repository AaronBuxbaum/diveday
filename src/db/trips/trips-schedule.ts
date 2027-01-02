import { and, asc, count, eq, gte, isNull, lt } from "drizzle-orm";
import { arrivalTrailHighWater } from "@/db/boarding/arrival-provenance";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { realignTripLinkExpiry } from "@/db/bookings/booking-capability-lifecycle";
import type { AppDb, AppTransaction, DbExecutor } from "@/db/client";
import { clearCrewAwayAcknowledgements } from "@/db/crew-and-boats/crew-away-acknowledgements";
import { flushUrgentCrewNotices, recordCrewTimeMoved } from "@/db/crew-and-boats/crew-notices";
import { recordShopActivity } from "@/db/day/shop-activity";
import { rewindowTripGearReservations } from "@/db/gear/gear";
import { rearmTripReminders } from "@/db/messages/reminder-rearm";
import { queryAll } from "@/db/platform/query-helpers";
import { rebindDepartureBoatSafetyTime } from "@/db/safety/boat-safety";
import type { Trip } from "@/db/schema";
import {
  bookings,
  crewMarks,
  interests,
  seatMarks,
  shops,
  tripDives,
  tripScheduleDays,
  tripStageEvents,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { forgetTranslationsOf } from "@/db/shop-setup/shop-text-translations";
import { shiftWeek } from "@/lib/crew-and-boats/week-board";
import { tripReservationWindow } from "@/lib/gear/gear";
import { firstRow } from "@/lib/platform/must-exist";
import { seatsWithinCertificate } from "@/lib/safety/boat-safety";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { calendarDateParts } from "@/lib/time/calendar-date-parts";
import { nowDate } from "@/lib/time/clock";
import { shiftInstantByCalendarDays, utcToWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { tripHasFinalHome } from "./trip-editability";
import { rememberUnnotifiedTripStart } from "./trip-reschedule-marker";
import { lockTripRevisionNotificationFence } from "./trip-revision-notification-fence";
import { tripShiftPlan } from "./trip-shift";
import { copiedRequirement, insertTripInstance, resolveCourse, validateBoat } from "./trips-create";
import { boatCertifiedPassengers, firstYardDayOn } from "./trips-queries";
import { recordSeriesSkip } from "./trips-series";

/**
 * The schedule builder's mutations (move, copy, remove), driven by `src/app/shop/[shopSlug]/schedule/board/actions.ts`.
 * A trip with any roll-call evidence (`countRollCallEvidence`, divers and crew) has sailed and is not editable here.
 */

/** The legs a shifted departure holds its hull on, for `hullHeldSpans`. */
function movedLegs(
  days: readonly { startsAt: Date; endsAt: Date }[],
  trip: { startsAt: Date; endsAt: Date },
  shift: (instant: Date) => Date,
): { startsAt: Date; endsAt: Date }[] {
  const legs = days.length > 0 ? days : [trip];
  return legs.map((leg) => ({ startsAt: shift(leg.startsAt), endsAt: shift(leg.endsAt) }));
}

/** {@link duplicateTrip}'s refusal: the copy's hull is in the yard on a day it would hold it. */
export const DUPLICATE_BOAT_OUT_OF_SERVICE = "boat_out_of_service" as const;

export type MoveTripOutcome =
  | {
      ok: true;
      trip: Trip;
      /** Where the departure sat before the move: what its divers were told. */
      previousStartsAt: Date;
      /** Reservations released because the unit is taken on the new dates; counted so the board says so. */
      gearReleased: number;
    }
  | { ok: false; reason: "not_found" | "not_scheduled" | "already_sailed" | "invalid" }
  /** The departure's hull is in the yard on a day it would land on; `on` is the first. */
  | { ok: false; reason: "boat_out_of_service"; on: CalendarDate };

/**
 * All head-count evidence (diver and crew roll call); any of it means sailed. Shared with the move preview
 * (`src/features/bookings/move-preflight/store.ts`); stricter than `rehearsalsWithEvidence` (`src/db/demo/rehearsals.ts`).
 */
export async function countRollCallEvidence(
  tx: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<number> {
  // `queryAll`, not `Promise.all`: every caller of this is a transaction --
  // one checked-out pg client, which queues a fan-out and warns that pg@9 will
  // refuse it (the file's other reader below).
  const [[divers], [crew]] = await queryAll(tx, [
    () =>
      tx
        .select({ n: count() })
        .from(seatMarks)
        .where(and(eq(seatMarks.shopId, shopId), eq(seatMarks.tripId, tripId))),
    () =>
      tx
        .select({ n: count() })
        .from(crewMarks)
        .where(and(eq(crewMarks.shopId, shopId), eq(crewMarks.tripId, tripId))),
  ]);
  return (divers?.n ?? 0) + (crew?.n ?? 0);
}

/**
 * Slide a departure to a new start; end and schedule days shift by the same wall-clock delta (`tripShiftPlan`).
 * Refuses roll-call history or a cancelled trip. The crew get a `time_moved` notice. `beforeMove` runs related DB
 * writes inside the transaction after the refusals; keep external effects out of it.
 */
export async function moveTrip(
  db: AppDb,
  shopId: string,
  tripId: string,
  startsAt: Date,
  options: {
    actorPersonId?: string | null;
    now?: Date;
    captureRescheduleStart?: boolean;
    beforeMove?: (tx: AppTransaction) => Promise<void>;
  } = {},
): Promise<MoveTripOutcome> {
  if (Number.isNaN(startsAt.getTime())) return { ok: false, reason: "invalid" };
  const now = options.now ?? nowDate();
  const departure = { moved: false };
  const outcome = await db.transaction(async (tx): Promise<MoveTripOutcome> => {
    await lockTripRevisionNotificationFence(tx, shopId, tripId, "revision-write");
    const [existing] = await tx
      .select()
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
    if (!existing) return { ok: false, reason: "not_found" };
    if (existing.status !== "scheduled") return { ok: false, reason: "not_scheduled" };

    if (
      (await tripHasFinalHome(tx, shopId, tripId, now)) ||
      (await countRollCallEvidence(tx, shopId, tripId)) > 0
    ) {
      return { ok: false, reason: "already_sailed" };
    }

    if (startsAt.getTime() === existing.startsAt.getTime())
      return { ok: true, trip: existing, previousStartsAt: existing.startsAt, gearReleased: 0 };

    const [shop] = await tx
      .select({ timezone: shops.timezone })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1);
    if (!shop) return { ok: false, reason: "not_found" };
    const shift = tripShiftPlan(existing.startsAt, startsAt, shop.timezone);
    // **A hull in the yard sails nothing**: every day
    // the moved departure would hold the boat it keeps, each leg from its
    // start through its end, read in the shop's zone.
    const meetingDays = await tx
      .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
      .from(tripScheduleDays)
      .where(eq(tripScheduleDays.tripId, tripId));
    const yardDay = await firstYardDayOn(
      tx,
      shopId,
      existing.boatId,
      movedLegs(meetingDays, existing, shift),
      shop.timezone,
    );
    if (yardDay) return { ok: false, reason: "boat_out_of_service", on: yardDay };
    await options.beforeMove?.(tx);

    const [trip] = await tx
      .update(tripsWithDeleted)
      .set({
        startsAt,
        endsAt: shift(existing.endsAt),
      })
      .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
      .returning();
    if (!trip) return { ok: false, reason: "not_found" };

    await rebindDepartureBoatSafetyTime(tx, { shopId, tripId, before: existing, after: trip, now });
    await realignTripLinkExpiry(tx, { shopId, tripId, endsAt: trip.endsAt, now });

    // A boat moved to another day is a new morning at the desk: nobody it saw
    // for the old date is checked in for the new one. A delay
    // within the day keeps the people already standing on the dock.
    const before = utcToWallTime(existing.startsAt, shop.timezone);
    const after = utcToWallTime(trip.startsAt, shop.timezone);
    if (before.year !== after.year || before.month !== after.month || before.day !== after.day) {
      await tx
        .update(bookings)
        .set({
          arrivalTrailAfterSeq: arrivalTrailHighWater,
          seatReopenedAt: now,
          runningLateAt: null,
        })
        .where(and(eq(bookings.tripId, tripId), eq(bookings.shopId, shopId)));
    }

    const days = await tx
      .select()
      .from(tripScheduleDays)
      .where(eq(tripScheduleDays.tripId, tripId));
    for (const day of days) {
      await tx
        .update(tripScheduleDays)
        .set({ startsAt: shift(day.startsAt), endsAt: shift(day.endsAt) })
        .where(eq(tripScheduleDays.id, day.id));
    }
    if (options.captureRescheduleStart) {
      await rememberUnnotifiedTripStart(tx, {
        shopId,
        tripId,
        previousStartsAt: existing.startsAt,
        now,
      });
    }

    // Gear windows are fixed at assign time, so they move with the departure.
    const gear = await rewindowTripGearReservations(tx, {
      shopId,
      tripId,
      window: tripReservationWindow(trip, shop.timezone),
    });
    // The divers' reminders fire again for the new date.
    await rearmTripReminders(tx, { shopId, tripId });
    // "Working it anyway" was said about the old dates.
    await clearCrewAwayAcknowledgements(tx, { shopId, tripId });
    await recordCrewTimeMoved(tx, {
      shopId,
      tripId,
      previousStartsAt: existing.startsAt,
      actorPersonId: options.actorPersonId ?? null,
      now,
    });
    if (options.actorPersonId) {
      await recordShopActivity(tx, {
        shopId,
        actorPersonId: options.actorPersonId,
        write: { code: "departure_moved", tripId },
      });
    }
    departure.moved = true;
    return {
      ok: true,
      trip,
      previousStartsAt: existing.startsAt,
      gearReleased: gear.released,
    };
  });
  // Late news goes now, not on the hour (`flushUrgentCrewNotices`).
  if (departure.moved) {
    await flushUrgentCrewNotices(db, { shopId, tripIds: [tripId], now });
    // Its manifest, and any charter whose training mark rests on its times.
    await publishManifestEvent(db, shopId, tripId);
  }
  return outcome;
}

export type DeleteTripOutcome =
  { ok: true } | { ok: false; reason: "not_found" | "has_roster" | "already_sailed" };

/**
 * Take an untouched departure off the board: soft (ADR 20260820-every-delete-is-soft), checked under a row lock.
 * A trip with a roster, wait list or roll call is cancelled instead (`setTripStatus`).
 */
export async function deleteTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  { actorPersonId }: { actorPersonId?: string } = {},
): Promise<DeleteTripOutcome> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: tripsWithDeleted.id,
        shopId: tripsWithDeleted.shopId,
        seriesId: tripsWithDeleted.seriesId,
        seriesOccurrenceDate: tripsWithDeleted.seriesOccurrenceDate,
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
    if (!existing) return { ok: false, reason: "not_found" };

    // Any booking at all, cancelled ones included: a cancelled booking is a
    // diver who was once on this manifest, and that is history to keep.
    const { roster } = firstRow(
      await tx.select({ roster: count() }).from(bookings).where(eq(bookings.tripId, tripId)),
      "the count of bookings",
    );
    if (roster > 0) return { ok: false, reason: "has_roster" };

    const { waiting } = firstRow(
      await tx
        .select({ waiting: count() })
        .from(interests)
        .where(
          and(
            eq(interests.scope, "departure"),
            eq(interests.askedBy, "diver"),
            eq(interests.tripId, tripId),
          ),
        ),
      "the count of waiting divers",
    );
    if (waiting > 0) return { ok: false, reason: "has_roster" };

    if (
      (
        await tx
          .select({ id: tripStageEvents.id })
          .from(tripStageEvents)
          .where(and(eq(tripStageEvents.shopId, shopId), eq(tripStageEvents.tripId, tripId)))
          .limit(1)
      ).length > 0 ||
      (await countRollCallEvidence(tx, shopId, tripId)) > 0
    ) {
      return { ok: false, reason: "already_sailed" };
    }

    // A removed series date leaves a skip, in the same transaction, or the next roll puts it back.
    await recordSeriesSkip(tx, existing);

    await tx
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(
        and(
          eq(tripsWithDeleted.id, tripId),
          eq(tripsWithDeleted.shopId, shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      );
    // Its Spanish description goes with it: a removed date is never shown again.
    await forgetTranslationsOf(tx, shopId, "trip", tripId);
    if (actorPersonId) {
      const write = { code: "departure_deleted" as const, tripId };
      await recordShopActivity(tx, { shopId, actorPersonId, write });
    }
    return { ok: true };
  });
}

/**
 * Copy a departure to a new start with the dive's definition, shifted DST-safe (`tripShiftPlan`); nothing about the
 * day (roster, wait list, crew, conditions, series). Refused when the hull is in the yard: null here,
 * {@link DUPLICATE_BOAT_OUT_OF_SERVICE} from {@link duplicateTripOrRefusal}.
 */
export async function duplicateTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  startsAt: Date,
): Promise<Trip | null> {
  const copy = await duplicateTripOrRefusal(db, shopId, tripId, startsAt);
  return copy === DUPLICATE_BOAT_OUT_OF_SERVICE ? null : copy;
}

/** {@link duplicateTrip}, naming the hull-in-the-yard refusal rather than folding it into null. */
export async function duplicateTripOrRefusal(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  startsAt: Date,
): Promise<Trip | null | typeof DUPLICATE_BOAT_OUT_OF_SERVICE> {
  if (Number.isNaN(startsAt.getTime())) return null;
  return db.transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(trips)
      .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
      .limit(1);
    if (!source) return null;

    const [shop] = await tx
      .select({ timezone: shops.timezone })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1);
    if (!shop) return null;
    const shift = tripShiftPlan(source.startsAt, startsAt, shop.timezone);
    // Sequential: a transaction is one client.
    const dives = await tx
      .select()
      .from(tripDives)
      .where(eq(tripDives.tripId, tripId))
      .orderBy(asc(tripDives.diveNumber));
    const days = await tx
      .select()
      .from(tripScheduleDays)
      .where(eq(tripScheduleDays.tripId, tripId))
      .orderBy(asc(tripScheduleDays.dayNumber));
    const { ok, course } = await resolveCourse(tx, shopId, source.courseId ?? undefined);
    if (!ok) return null;
    // Re-checked: an id written before `validateBoat` must not propagate across tenants.
    const boatId = (await validateBoat(tx, shopId, source.boatId)) ? source.boatId : null;
    if (await firstYardDayOn(tx, shopId, boatId, movedLegs(days, source, shift), shop.timezone)) {
      return DUPLICATE_BOAT_OUT_OF_SERVICE;
    }
    // **A copy starts inside the certificate** (H-20261009-certificate-caps-seats). The source may predate
    // the refusal, or sit on a hull whose certificate was recorded since; the
    // copy takes the lower number rather than carrying the old one forward.
    const seats = seatsWithinCertificate(
      { capacity: source.capacity, diverCapacity: source.diverCapacity },
      await boatCertifiedPassengers(tx, shopId, boatId),
    );

    return insertTripInstance(tx, {
      shopId,
      // The source's gates, chosen or default, as staff left them.
      requirement: await copiedRequirement(tx, shopId, tripId),
      courseId: source.courseId ?? undefined,
      course,
      title: source.title,
      description: source.description ?? undefined,
      startsAt,
      endsAt: shift(source.endsAt),
      capacity: seats.capacity,
      plannedDives: source.plannedDives,
      priceCents: source.priceCents,
      depositCents: source.depositCents,
      shopDefaultFields: source.shopDefaultFields,
      minimumBookings: source.minimumBookings,
      minimumDecisionHours: source.minimumDecisionHours,
      // A copy carries the same snorkel and ride-along seats; it holds no
      // bookings yet, so no limit can fall below the divers aboard.
      snorkelerPriceCents: source.snorkelerPriceCents,
      riderPriceCents: source.riderPriceCents,
      diverCapacity: seats.diverCapacity,
      cancellationWindowHours: source.cancellationWindowHours,
      isPrivate: source.isPrivate,
      // A copy of a rehearsal is a rehearsal: copying a practice day forward
      // must not put a real, bookable departure on the board.
      isRehearsal: source.isRehearsal,
      // Copied like every other stated fact about the departure. A shop that
      // marked a charter self-guided and then copied it to next Saturday must
      // not find the copy raising the row the mark exists to silence.
      selfGuided: source.selfGuided,
      // Copied too: a copy of a decompression charter is one (H-20260916-may-diveday-assert-about).
      exceedsNoDecoLimits: source.exceedsNoDecoLimits,
      diveMode: source.diveMode,
      // Copied outright: `lens_id` was always tenant-checked, and a soft-deleted lens keeps its past days.
      lensId: source.lensId,
      // Re-checked above (`validateBoat`).
      boatId,
      drafts: dives.map((dive) => ({
        diveNumber: dive.diveNumber,
        title: dive.title,
        diveSiteId: dive.diveSiteId,
        description: dive.description,
        // The same sites in the same order is the same run out and back, so a
        // copied departure keeps its legs (ADR 20260815-per-leg-travel-minutes).
        travelMinutes: dive.travelMinutes,
      })),
      scheduleDays: days.map((day) => ({
        dayNumber: day.dayNumber,
        startsAt: shift(day.startsAt),
        endsAt: shift(day.endsAt),
      })),
    });
  });
}

/** 52 weeks: the same weekday a year on, so a Saturday boat lands on a Saturday. */
const YEAR_OF_WEEKS = 52;

/** The instants a shop-local week runs between, Monday 00:00 to the next. */
function weekWindow(weekStart: CalendarDate, timeZone: string): { from: Date; to: Date } {
  const midnight = (iso: CalendarDate) => {
    return wallTimeToUtc({ ...calendarDateParts(iso), hour: 0, minute: 0 }, timeZone);
  };
  return { from: midnight(weekStart), to: midnight(shiftWeek(weekStart, 1)) };
}

/** A year-ago week's live, scheduled, non-rehearsal departures that a copy would restore. */
export async function departuresWeekBefore(
  db: DbExecutor,
  shopId: string,
  weekStart: CalendarDate,
  timeZone: string,
): Promise<{ id: string; startsAt: Date }[]> {
  const { from, to } = weekWindow(shiftWeek(weekStart, -YEAR_OF_WEEKS), timeZone);
  return db
    .select({ id: trips.id, startsAt: trips.startsAt })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        eq(trips.isRehearsal, false),
        gte(trips.startsAt, from),
        lt(trips.startsAt, to),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
}

export type CopyWeekOutcome =
  { ok: true; tripIds: string[] } | { ok: false; reason: "week_not_empty" | "nothing_to_copy" };

/**
 * "Last year this week": copy each departure 52 weeks on via `duplicateTrip`, never the crew. Refuses a week that
 * already has a live departure; skips copies that would already have left.
 */
export async function copyWeekFromYearBefore(
  db: AppDb,
  shopId: string,
  weekStart: CalendarDate,
  timeZone: string,
  { actorPersonId, now = nowDate() }: { actorPersonId: string; now?: Date },
): Promise<CopyWeekOutcome> {
  const { from, to } = weekWindow(weekStart, timeZone);
  return db.transaction(async (tx) => {
    // The shop row, locked, so two taps at once queue behind one another and
    // the second finds the week no longer empty.
    await tx.select({ id: shops.id }).from(shops).where(eq(shops.id, shopId)).for("no key update");
    const [present] = await tx
      .select({ n: count() })
      .from(trips)
      .where(
        and(
          eq(trips.shopId, shopId),
          eq(trips.status, "scheduled"),
          gte(trips.startsAt, from),
          lt(trips.startsAt, to),
        ),
      );
    if ((present?.n ?? 0) > 0) return { ok: false, reason: "week_not_empty" };
    const sources = await departuresWeekBefore(tx, shopId, weekStart, timeZone);
    const tripIds: string[] = [];
    for (const source of sources) {
      const startsAt = shiftInstantByCalendarDays(source.startsAt, YEAR_OF_WEEKS * 7, timeZone);
      if (!(startsAt.getTime() > now.getTime())) continue;
      const copy = await duplicateTrip(tx, shopId, source.id, startsAt);
      // A copy whose hull is in the yard that week is left off (null),
      // like one that would already have left.
      if (!copy) continue;
      tripIds.push(copy.id);
      const write = { code: "departure_copied" as const, tripId: copy.id };
      await recordShopActivity(tx, { shopId, actorPersonId, write });
    }
    return tripIds.length > 0 ? { ok: true, tripIds } : { ok: false, reason: "nothing_to_copy" };
  });
}
