import { and, asc, count, eq, gte, inArray, isNull, max, ne } from "drizzle-orm";
import { recordedRollCallRows } from "@/db/boarding/roll-call-history";
import type { AppDb, AppTransaction } from "@/db/client";
import {
  boats,
  bookings,
  executedDives,
  shops,
  tripDives,
  tripSeries,
  tripSeriesCrew,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { maxRecordedDiveNumber } from "@/lib/boarding/manifests";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import type { NotificationProvider } from "@/lib/messages/notifications";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { seatsWithinCertificate } from "@/lib/safety/boat-safety";
import {
  type CalendarDate,
  calendarDateInTimezone,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { isValidWeeklyPattern, type WeekdaySet } from "@/lib/trips/recurrence";
import { tripSiteList, tripSiteListChanged } from "@/lib/trips/trip-revision";
import { type BlowoutRefundMode, callDayBlowout } from "./blowouts";
import { recordSiteRunChange, tripSiteRunSnapshot } from "./trip-change-events";
import { lockTripRevisionNotificationFences } from "./trip-revision-notification-fence";
import { replaceTripDives } from "./trips-create";
import { setTripCrew } from "./trips-crew";
import { getTripCrewAssignments, getTripCrewAssignmentsByTrip } from "./trips-crew-reads";
import { liveBookingJoin } from "./trips-queries";
import { listOffCadenceSeriesTrips } from "./trips-series-reads";
import { rollSeriesForward, type SeriesRollResult } from "./trips-series-roll";

/** What "Cancel every upcoming date" and "Take them off" did. */
export type SeriesCancelResult = {
  /** Dates taken off the board, each with its own cascade record. */
  cancelled: number;
  /** Dates that could not be called (underway, or the call failed) and still stand. */
  skipped: number;
  /** Booked divers the cancelled dates reached, one message each. */
  divers: number;
  /** The dates taken off the board, for their activity lines. */
  tripIds: string[];
};

/** Who is calling a run's dates off, and the seams a test replaces. */
export type SeriesCallOffInput = {
  shopId: string;
  seriesId: string;
  /** A staffer's act, never a system pass: the crew's news names them. */
  calledByPersonId: string;
  now?: Date;
  /** Injectable for tests; default to the configured provider and Stripe seam. */
  provider?: NotificationProvider;
  checkout?: CheckoutProvider;
  /** Refunds now or held for a refund holder (H-20261013-call-off-queues-refunds); absent means now. */
  refunds?: BlowoutRefundMode;
};

/** Send these dates through the blow-out cascade as a run that stopped (cause `run_ended`). */
async function callOffSeriesDates(
  db: AppDb,
  input: SeriesCallOffInput,
  upcoming: readonly { id: string }[],
  now: Date,
): Promise<SeriesCancelResult> {
  if (upcoming.length === 0) return { cancelled: 0, skipped: 0, divers: 0, tripIds: [] };
  const results = await callDayBlowout(db, {
    shopId: input.shopId,
    tripIds: upcoming.map((trip) => trip.id),
    calledByPersonId: input.calledByPersonId,
    cause: "run_ended",
    now,
    provider: input.provider,
    checkout: input.checkout,
    refunds: input.refunds,
  });
  const tripIds: string[] = [];
  let divers = 0;
  for (const { tripId, outcome } of results) {
    if (!outcome.ok) continue;
    tripIds.push(tripId);
    divers += outcome.total;
  }
  return { cancelled: tripIds.length, skipped: results.length - tripIds.length, divers, tripIds };
}

/**
 * Cancel the off-cadence dates through the blow-out cascade (H-20261013-cancelling-a-run-refunds).
 * Re-derives the list rather than trusting form ids; the cascade re-checks each date under its row lock.
 */
export async function cancelOffCadenceSeriesTrips(
  db: AppDb,
  input: SeriesCallOffInput,
): Promise<SeriesCancelResult> {
  const now = input.now ?? nowDate();
  const stale = await listOffCadenceSeriesTrips(db, input.shopId, input.seriesId, now);
  return callOffSeriesDates(db, input, stale, now);
}

export type SeriesCadencePatch = {
  intervalWeeks: number;
  weekdays: WeekdaySet;
  /** The new last date, or null to let the run keep going. */
  endsOn: CalendarDate | null;
};

export type SeriesCadenceUpdate = {
  /** Dates the widened cadence put on the board in the same call. */
  created: number;
  /** Upcoming dates the narrowed cadence no longer fires on — offered, never cancelled here. */
  offCadence: number;
};

/** Change a series' weekdays, interval and end; `docs/engineering/code-notes/db-trips-trips-series.md`. */
export async function editSeriesCadence(
  db: AppDb,
  shopId: string,
  seriesId: string,
  patch: SeriesCadencePatch,
  now: Date = nowDate(),
): Promise<SeriesCadenceUpdate | null> {
  if (!isValidWeeklyPattern({ intervalWeeks: patch.intervalWeeks, weekdays: patch.weekdays })) {
    return null;
  }
  if (patch.endsOn !== null && !isValidCalendarDate(patch.endsOn)) return null;
  const [row] = await db
    .select({ id: tripSeries.id })
    .from(tripSeries)
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  if (!row) return null;

  await db
    .update(tripSeries)
    .set({
      intervalWeeks: patch.intervalWeeks,
      weekdayMask: patch.weekdays,
      endsOn: patch.endsOn,
    })
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)));

  const rolled = await rollSeriesForward(db, shopId, seriesId, now);
  const offCadence = await listOffCadenceSeriesTrips(db, shopId, seriesId, now);
  return { created: rolled?.created ?? 0, offCadence: offCadence.length };
}

/**
 * Stop a series (`ends_on` = today in the shop's zone; existing dates stay) or restart it (clears `ends_on` and
 * refills the horizon). Null when unknown; `created` counts restarted dates.
 */
export async function setSeriesRepeat(
  db: AppDb,
  shopId: string,
  seriesId: string,
  keepRepeating: boolean,
  now: Date = nowDate(),
): Promise<SeriesRollResult | null> {
  const [row] = await db
    .select({ id: tripSeries.id, timeZone: shops.timezone })
    .from(tripSeries)
    .innerJoin(shops, eq(shops.id, tripSeries.shopId))
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)))
    .limit(1);
  if (!row) return null;
  await db
    .update(tripSeries)
    .set({ endsOn: keepRepeating ? null : calendarDateInTimezone(now, row.timeZone) })
    .where(and(eq(tripSeries.id, seriesId), eq(tripSeries.shopId, shopId)));
  if (!keepRepeating) return { created: 0, inTheYard: [] };
  return (await rollSeriesForward(db, shopId, seriesId, now)) ?? { created: 0, inTheYard: [] };
}

/** Cancel every future still-scheduled instance; `docs/engineering/code-notes/db-trips-trips-series.md`. */
export async function cancelFutureSeriesTrips(
  db: AppDb,
  input: SeriesCallOffInput,
): Promise<SeriesCancelResult | null> {
  const now = input.now ?? nowDate();
  // Which dates to call is read before the repeat stops, so the dates and the
  // stop are one decision; the run still stops before any date is called.
  const upcoming = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.seriesId, input.seriesId),
        eq(trips.shopId, input.shopId),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, now),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const stopped = await setSeriesRepeat(db, input.shopId, input.seriesId, false, now);
  if (!stopped) return null;
  return callOffSeriesDates(db, input, upcoming, now);
}

export type SeriesCrewApplyResult = { updated: number; skipped: number };

/**
 * Give a run a standing crew (ADR 20260810-open-ended-recurring-trips) on every future date and every date the
 * roll adds. Each date goes through `setTripCrew`; a conflicting date keeps its crew and counts as skipped.
 * `standing: false` turns it off without changing any date. Null when the trip is not in this series.
 */
export async function setSeriesStandingCrew(
  db: AppDb,
  input: {
    shopId: string;
    seriesId: string;
    sourceTripId: string;
    standing: boolean;
    actorPersonId: string | null;
    now?: Date;
  },
): Promise<SeriesCrewApplyResult | null> {
  const now = input.now ?? nowDate();
  const [source] = await db
    .select({ id: trips.id })
    .from(trips)
    .innerJoin(tripSeries, eq(tripSeries.id, trips.seriesId))
    .where(
      and(
        eq(trips.id, input.sourceTripId),
        eq(trips.shopId, input.shopId),
        eq(trips.seriesId, input.seriesId),
        eq(tripSeries.shopId, input.shopId),
      ),
    )
    .limit(1);
  if (!source) return null;
  const crew = input.standing
    ? await getTripCrewAssignments(db, input.shopId, input.sourceTripId)
    : [];
  // A date with nobody on it has no crew to stand: turning it "on" from there
  // would strip every upcoming date's own crew, so it stays off instead.
  const standing = input.standing && crew.length > 0;
  // The run's crew is written whole: the rows are the switch, so "off" is none.
  await db.transaction(async (tx) => {
    await tx
      .delete(tripSeriesCrew)
      .where(
        and(eq(tripSeriesCrew.seriesId, input.seriesId), eq(tripSeriesCrew.shopId, input.shopId)),
      );
    if (standing) {
      await tx.insert(tripSeriesCrew).values(
        crew.map((member) => ({
          shopId: input.shopId,
          seriesId: input.seriesId,
          personId: member.personId,
          tripRole: member.tripRole,
        })),
      );
    }
  });
  if (!standing) return { updated: 0, skipped: 0 };

  const siblings = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.seriesId, input.seriesId),
        eq(trips.shopId, input.shopId),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, now),
        ne(trips.id, input.sourceTripId),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id));
  const wanted = crewKey(crew);
  // Every date's crew in one read, not one per date; the writes stay one at a
  // time, each through `setTripCrew`.
  const crewByTrip = await getTripCrewAssignmentsByTrip(
    db,
    input.shopId,
    siblings.map((sibling) => sibling.id),
  );
  let updated = 0;
  let skipped = 0;
  for (const sibling of siblings) {
    // A date already crewed exactly so is left alone: no write, no news.
    if (crewKey(crewByTrip.get(sibling.id) ?? []) === wanted) {
      updated += 1;
      continue;
    }
    const saved = await setTripCrew(
      db,
      input.shopId,
      sibling.id,
      crew.map((member) => ({ personId: member.personId, tripRole: member.tripRole })),
      { actorPersonId: input.actorPersonId, now, requireScheduledShift: true },
    );
    if (saved) updated += 1;
    else skipped += 1;
  }
  return { updated, skipped };
}

/** A crew as one comparable string: who, and the job each does. */
function crewKey(crew: readonly { personId: string; tripRole: TripCrewRole | null }[]): string {
  return crew
    .map((member) => `${member.personId}:${member.tripRole ?? ""}`)
    .sort()
    .join(",");
}

type SeriesDetails = {
  shopId: string;
  seriesId: string;
  sourceTripId: string;
  now?: Date;
  /** Who applied it, for each moved date's site-change ledger entry. */
  actorPersonId?: string | null;
};

/** The series' other future dates, locked and with the seats each holds. */
async function lockFutureSiblings(
  tx: AppTransaction,
  { shopId, seriesId, sourceTripId, now }: Required<Omit<SeriesDetails, "actorPersonId">>,
) {
  const siblingScope = and(
    eq(tripsWithDeleted.seriesId, seriesId),
    eq(tripsWithDeleted.shopId, shopId),
    eq(tripsWithDeleted.status, "scheduled"),
    gte(tripsWithDeleted.startsAt, now),
    ne(tripsWithDeleted.id, sourceTripId),
  );
  // Candidate ids first, then revision fences in sorted order: a reschedule takes its fence before the trip row.
  const candidateIds = await tx
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(and(isNull(tripsWithDeleted.deletedAt), siblingScope))
    .orderBy(asc(tripsWithDeleted.id));
  const candidateTripIds = candidateIds.map((candidate) => candidate.id);
  await lockTripRevisionNotificationFences(tx, shopId, candidateTripIds);
  const isCandidate = and(siblingScope, inArray(tripsWithDeleted.id, candidateTripIds));

  // Lock every sibling (`for no key update`) before counting seats, rechecking eligibility after any wait.
  await tx
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(and(isNull(tripsWithDeleted.deletedAt), isCandidate))
    .orderBy(asc(tripsWithDeleted.id))
    .for("no key update");
  return (
    tx
      .select({
        id: tripsWithDeleted.id,
        diverCapacity: tripsWithDeleted.diverCapacity,
        certifiedPassengers: boats.certifiedPassengers,
        booked: count(bookings.id),
      })
      .from(tripsWithDeleted)
      .leftJoin(
        boats,
        and(eq(boats.id, tripsWithDeleted.boatId), eq(boats.shopId, tripsWithDeleted.shopId)),
      )
      // The seats somebody is holding, as everywhere else: a no-show has
      // released theirs (`seatHeld`).
      .leftJoin(bookings, liveBookingJoin(tripsWithDeleted))
      .where(and(isNull(tripsWithDeleted.deletedAt), isCandidate))
      .groupBy(tripsWithDeleted.id, boats.id)
      .orderBy(asc(tripsWithDeleted.id))
  );
}

/** The last dive each of these dates has on record, by roll call or by a logged dive. */
async function lastRecordedDives(
  tx: AppTransaction,
  shopId: string,
  siblingIds: string[],
): Promise<Map<string, number>> {
  // Divers and crew alike, as the single edit reads them (`recordedRollCallRows`).
  const siblingCheckpoints = await recordedRollCallRows(tx, shopId, siblingIds);
  const checkpointsByTrip = new Map<string, typeof siblingCheckpoints>();
  for (const row of siblingCheckpoints) {
    const list = checkpointsByTrip.get(row.tripId) ?? [];
    list.push(row);
    checkpointsByTrip.set(row.tripId, list);
  }

  const executedByTrip = new Map(
    siblingIds.length === 0
      ? []
      : (
          await tx
            .select({ tripId: executedDives.tripId, lastDive: max(executedDives.diveNumber) })
            .from(executedDives)
            .where(
              and(
                eq(executedDives.shopId, shopId),
                inArray(executedDives.tripId, siblingIds),
                isNull(executedDives.deletedAt),
              ),
            )
            .groupBy(executedDives.tripId)
        ).map((row) => [row.tripId, row.lastDive ?? 0] as const),
  );
  return new Map(
    siblingIds.map((tripId) => [
      tripId,
      Math.max(
        maxRecordedDiveNumber(checkpointsByTrip.get(tripId) ?? []),
        executedByTrip.get(tripId) ?? 0,
      ),
    ]),
  );
}

/** Each date's dive sites as planned now, so the calendar revision moves only for a date whose sites change. */
async function plannedDivesByTrip(
  tx: AppTransaction,
  siblingIds: string[],
): Promise<Map<string, Array<{ diveNumber: number; diveSiteId: string | null }>>> {
  const siblingDives =
    siblingIds.length > 0
      ? await tx
          .select({
            tripId: tripDives.tripId,
            diveNumber: tripDives.diveNumber,
            diveSiteId: tripDives.diveSiteId,
          })
          .from(tripDives)
          .where(inArray(tripDives.tripId, siblingIds))
      : [];
  const divesByTrip = new Map<string, Array<{ diveNumber: number; diveSiteId: string | null }>>();
  for (const row of siblingDives) {
    const list = divesByTrip.get(row.tripId) ?? [];
    list.push({ diveNumber: row.diveNumber, diveSiteId: row.diveSiteId });
    divesByTrip.set(row.tripId, list);
  }
  return divesByTrip;
}

/**
 * Copy one date's details onto every future still-scheduled sibling; date, crew, roster and status stay.
 * Seats stop at each hull's certificate (H-20261009-certificate-caps-seats); a sibling holding more is skipped.
 */
export async function applyDetailsToFutureSeries(
  db: AppDb,
  { shopId, seriesId, sourceTripId, now = nowDate(), actorPersonId = null }: SeriesDetails,
): Promise<{ updated: number; skipped: number } | null> {
  return db.transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(trips)
      .where(
        and(eq(trips.id, sourceTripId), eq(trips.shopId, shopId), eq(trips.seriesId, seriesId)),
      )
      .limit(1);
    if (!source) return null;
    const sourceDives = await tx
      .select()
      .from(tripDives)
      .where(eq(tripDives.tripId, sourceTripId))
      .orderBy(asc(tripDives.diveNumber));
    const drafts = sourceDives.map((dive) => ({
      diveNumber: dive.diveNumber,
      title: dive.title,
      diveSiteId: dive.diveSiteId,
      description: dive.description,
      travelMinutes: dive.travelMinutes,
    }));

    const siblings = await lockFutureSiblings(tx, { shopId, seriesId, sourceTripId, now });

    // A bulk apply must not orphan a sibling's roll-call checkpoints (CR-006), as `editTrip`.
    const siblingIds = siblings.map((sibling) => sibling.id);
    const recordedDives = await lastRecordedDives(tx, shopId, siblingIds);

    const divesByTrip = await plannedDivesByTrip(tx, siblingIds);
    const sourceSites = tripSiteList(drafts);

    let updated = 0;
    let skipped = 0;
    for (const sibling of siblings) {
      // Seats stop at each hull's certificate (H-20261009-certificate-caps-seats), divers-only limit too.
      const seats = seatsWithinCertificate(
        { capacity: source.capacity, diverCapacity: sibling.diverCapacity },
        sibling.certifiedPassengers,
      );
      if (seats.capacity < sibling.booked) {
        skipped += 1;
        continue;
      }
      if (source.plannedDives < (recordedDives.get(sibling.id) ?? 0)) {
        skipped += 1;
        continue;
      }
      const siteListMoved = tripSiteListChanged(
        tripSiteList(divesByTrip.get(sibling.id) ?? []),
        sourceSites,
      );
      await tx
        .update(tripsWithDeleted)
        .set({
          title: source.title,
          description: source.description,
          capacity: seats.capacity,
          diverCapacity: seats.diverCapacity,
          plannedDives: source.plannedDives,
          priceCents: source.priceCents,
          depositCents: source.depositCents,
          cancellationWindowHours: source.cancellationWindowHours,
        })
        .where(and(eq(tripsWithDeleted.id, sibling.id), eq(tripsWithDeleted.shopId, shopId)));
      await replaceTripDives(tx, shopId, sibling.id, drafts);
      // Each date whose run of sites moved tells its own divers.
      if (siteListMoved) {
        await recordSiteRunChange(tx, {
          shopId,
          tripId: sibling.id,
          before: await tripSiteRunSnapshot(
            tx,
            shopId,
            tripSiteList(divesByTrip.get(sibling.id) ?? []),
          ),
          after: await tripSiteRunSnapshot(tx, shopId, sourceSites),
          actorPersonId,
          occurredAt: now,
        });
      }
      updated += 1;
    }
    return { updated, skipped };
  });
}
