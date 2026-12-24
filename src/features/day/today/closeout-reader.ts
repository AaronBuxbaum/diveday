import {
  and,
  asc,
  eq,
  getViewSelectedFields,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  ne,
} from "drizzle-orm";
import { listDepartureRollCallByTrip, readAfterDiveRollCallByTrip } from "@/db/boarding/manifests";
import { effectiveCausalRowsForDb } from "@/db/boarding/roll-call-causal-store";
import { newestMarkFirst, oldestMarkFirst } from "@/db/boarding/roll-call-order";
import type { AppDb } from "@/db/client";
import { isDemoShopWithDemoOwnerOrCaptainAccount } from "@/db/demo/demo-account-guard";
import {
  bookings,
  crewMarks,
  diveSites,
  executedDives,
  includingRemoved,
  notificationDeliveries,
  peopleWithRemoved,
  seatMarks,
  tripAssignments,
  tripDives,
  trips,
} from "@/db/schema";
import { AT_SEA_DUSK_TITLE, DEMO_SHOP_TIMEZONE, demoFinishedDuskDeparture } from "@/db/seed";
import { meetingWindowsByTrip, rollCallDayIndex } from "@/db/trips/trip-meeting-windows";
import { listShopDayDepartures, notRehearsal, seatNotCancelled } from "@/db/trips/trips";
import {
  listCrewRecapPhotosForTrips,
  listRecapPhotosForTrips,
} from "@/features/after-the-dive/recap";
import { listRollCallGaps, oneRowPerHalf } from "@/features/boarding/roll-call-gaps";
import { seatSailed } from "@/features/bookings/seat-sailed";
import { listPrepChecklists, type TripPrepShop } from "@/features/trips/trip-prep";
import { latestTripStagesByTrip } from "@/features/trips/trip-stages";
import { type CrewRollCallSubject, isRecordedAshore } from "@/lib/boarding/manifests";
import {
  carryForwardNotBoarded,
  compareMarkOrder,
  rollCallCheckpoints,
} from "@/lib/boarding/roll-call";
import type { DayLoadOutReading } from "@/lib/day/closeout-kinds";
import { log } from "@/lib/platform/log";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds, shopDaysBounds } from "@/lib/time/zoned";
import {
  assembleDayCloseout,
  assembleEveningClose,
  type DayCloseoutState,
  dayLoadOut,
  loadOutDue,
  tomorrowNoon,
} from "./closeout";
import { closeoutRoleOverlap } from "./closeout-role-overlap";

/**
 * The db half of the day's closing state (ADR 20260827-clearwater-surface-language): facts through
 * `listRollCallGaps`, assembly in `closeout.ts`. Detects nothing of its own, so evening and queue agree.
 */

/**
 * Carry-forward: a crew member ashore at the dock is accounted for at every later checkpoint
 * (`carryForwardNotBoarded`), as the manifest walks it.
 */
function crewSubjectsAtClose(
  plannedDives: number,
  personIds: readonly string[],
  standing: (personId: string, checkpoint: string) => "boarded" | "not_boarded" | undefined,
): CrewRollCallSubject[] {
  const checkpoints = rollCallCheckpoints(plannedDives);
  return personIds.map((personId) => {
    const perCheckpoint = checkpoints.map((checkpoint) => {
      const state = standing(personId, checkpoint);
      return state ? { state } : undefined;
    });
    return { rollCall: carryForwardNotBoarded(perCheckpoint).at(-1) };
  });
}

/** Backwards-looking, like `listRollCallGaps`. */
function closeoutTripRows(
  db: AppDb,
  shopId: string,
  bounds: { from: Date; to: Date },
  options: DayTripOptions,
) {
  return db
    .select({
      id: trips.id,
      title: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      capacity: trips.capacity,
      plannedDives: trips.plannedDives,
      priceCents: trips.priceCents,
      recapShoutout: trips.recapShoutout,
      recapAutoSendPaused: trips.recapAutoSendPaused,
      recapAutoSendAt: trips.recapAutoSendAt,
    })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        // diveday:allow-rehearsal: Today keeps a rehearsal in the water on its spine; a past day does not.
        ...(options.rehearsals === false ? [notRehearsal(trips)] : []),
        ...(options.tripId ? [eq(trips.id, options.tripId)] : []),
        gte(trips.startsAt, bounds.from),
        lt(trips.startsAt, bounds.to),
      ),
    );
}

type CloseoutTripRow = Awaited<ReturnType<typeof closeoutTripRows>>[number];

// Two counts off one roster: `booked` (what the debrief subtracts from capacity) and `sailed` (who the
// day carried, via `seatSailed`, which needs the roll-call reads below).
function closeoutRosterSeats(db: AppDb, shopId: string, tripIds: string[]) {
  return db
    .select({
      tripId: bookings.tripId,
      bookingId: bookings.id,
      personId: bookings.personId,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      status: bookings.status,
    })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), inArray(bookings.tripId, tripIds), seatNotCancelled));
}

function closeoutRecapDeliveries(db: AppDb, shopId: string, tripIds: string[]) {
  return db
    .select({
      tripId: bookings.tripId,
      bookingStatus: bookings.status,
      deliveryStatus: notificationDeliveries.status,
      attemptedAt: notificationDeliveries.attemptedAt,
    })
    .from(bookings)
    .leftJoin(
      notificationDeliveries,
      and(
        eq(notificationDeliveries.bookingId, bookings.id),
        eq(notificationDeliveries.shopId, shopId),
        eq(notificationDeliveries.kind, "trip_recap"),
      ),
    )
    .where(and(eq(bookings.shopId, shopId), inArray(bookings.tripId, tripIds)));
}

// `trip_assignments` has no `shop_id`: tenancy through `trips`.
function closeoutCrewAssignments(db: AppDb, shopId: string, tripIds: string[]) {
  return db
    .select({ tripId: tripAssignments.tripId, personId: tripAssignments.personId })
    .from(tripAssignments)
    .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
    .where(and(eq(trips.shopId, shopId), inArray(tripAssignments.tripId, tripIds)));
}

// `listRollCallGaps`'s guard; oldest first, so the last row read stands.
function closeoutCrewMarks(db: AppDb, shopId: string, tripIds: string[]) {
  return db
    .select({
      event: getViewSelectedFields(crewMarks),
      day: rollCallDayIndex(crewMarks),
    })
    .from(crewMarks)
    .innerJoin(
      tripAssignments,
      and(
        eq(tripAssignments.tripId, crewMarks.tripId),
        eq(tripAssignments.personId, crewMarks.crewPersonId),
      ),
    )
    .where(and(eq(crewMarks.shopId, shopId), inArray(crewMarks.tripId, tripIds)))
    .orderBy(...oldestMarkFirst(crewMarks));
}

// A dive with no planned site is not a change.
function closeoutPlanChanges(db: AppDb, shopId: string, tripIds: string[]) {
  return db
    .select({
      tripId: executedDives.tripId,
      diveNumber: executedDives.diveNumber,
      siteName: diveSites.name,
      reasonCode: executedDives.planChangeReason,
    })
    .from(executedDives)
    .innerJoin(trips, eq(trips.id, executedDives.tripId))
    .innerJoin(diveSites, eq(diveSites.id, executedDives.actualSiteId))
    .innerJoin(
      tripDives,
      and(
        eq(tripDives.tripId, executedDives.tripId),
        eq(tripDives.diveNumber, executedDives.diveNumber),
      ),
    )
    .where(
      and(
        eq(executedDives.shopId, shopId),
        inArray(executedDives.tripId, tripIds),
        isNull(executedDives.deletedAt),
        isNotNull(tripDives.diveSiteId),
        ne(tripDives.diveSiteId, executedDives.actualSiteId),
      ),
    )
    .orderBy(asc(executedDives.diveNumber));
}

// So an open count on an earlier dive never reads as one being taken.
function closeoutLoggedDives(db: AppDb, shopId: string, tripIds: string[]) {
  return db
    .select({
      tripId: executedDives.tripId,
      loggedDives: max(executedDives.diveNumber),
    })
    .from(executedDives)
    .where(
      and(
        eq(executedDives.shopId, shopId),
        inArray(executedDives.tripId, tripIds),
        isNull(executedDives.deletedAt),
      ),
    )
    .groupBy(executedDives.tripId);
}

function recapStateByTripFrom(
  recapDeliveries: Awaited<ReturnType<typeof closeoutRecapDeliveries>>,
) {
  const recapStateByTrip = new Map<
    string,
    { total: number; sent: number; failed: number; latest: Date | null }
  >();
  for (const delivery of recapDeliveries) {
    if (delivery.bookingStatus === "cancelled" || delivery.bookingStatus === "no_show") continue;
    const state = recapStateByTrip.get(delivery.tripId) ?? {
      total: 0,
      sent: 0,
      failed: 0,
      latest: null,
    };
    state.total++;
    if (delivery.deliveryStatus === "sent") {
      state.sent++;
      if (delivery.attemptedAt && (!state.latest || delivery.attemptedAt > state.latest)) {
        state.latest = delivery.attemptedAt;
      }
    } else if (delivery.deliveryStatus === "failed") {
      state.failed++;
    }
    recapStateByTrip.set(delivery.tripId, state);
  }
  return recapStateByTrip;
}

async function standingCrewResults(
  db: AppDb,
  crewResults: Awaited<ReturnType<typeof closeoutCrewMarks>>,
  rehearsals: boolean | undefined,
) {
  const standingCrewResult = new Map<string, "boarded" | "not_boarded">();
  const effectiveCrew =
    rehearsals === false
      ? crewResults
      : await effectiveCausalRowsForDb(db, crewResults, { allSubjectEvents: true });
  for (const { event } of effectiveCrew) {
    if (!event.crewPersonId) continue;
    const key = `${event.tripId}\0${event.crewPersonId}\0${event.checkpoint}`;
    // An undo is "no result".
    if (event.status === "cleared") standingCrewResult.delete(key);
    else standingCrewResult.set(key, event.status);
  }
  return standingCrewResult;
}

type CloseoutTallies = {
  roster: Awaited<ReturnType<typeof closeoutRosterSeats>>;
  countsAsSailed: ReturnType<typeof closeoutSailedReader>;
  afterDiveReads: Awaited<ReturnType<typeof readAfterDiveRollCallByTrip>>;
  bookedByTrip: Map<string, number>;
  sailedByTrip: Map<string, number>;
  stagesByTrip: Awaited<ReturnType<typeof latestTripStagesByTrip>>;
  meetingWindows: Awaited<ReturnType<typeof meetingWindowsByTrip>>;
  crewByTrip: Map<string, Awaited<ReturnType<typeof closeoutCrewAssignments>>>;
  standingCrewResult: Awaited<ReturnType<typeof standingCrewResults>>;
  loggedDivesByTrip: Map<string, number>;
  planChangesByTrip: Map<string, Awaited<ReturnType<typeof closeoutPlanChanges>>>;
  recapStateByTrip: ReturnType<typeof recapStateByTripFrom>;
  photosByTrip: Map<string, Awaited<ReturnType<typeof listRecapPhotosForTrips>>>;
  crewPhotosByTrip: Map<string, Awaited<ReturnType<typeof listCrewRecapPhotosForTrips>>>;
};

function closeoutTrip(row: CloseoutTripRow, tallies: CloseoutTallies) {
  const {
    roster,
    countsAsSailed,
    afterDiveReads,
    bookedByTrip,
    sailedByTrip,
    stagesByTrip,
    meetingWindows,
    loggedDivesByTrip,
    planChangesByTrip,
    recapStateByTrip,
    photosByTrip,
    crewPhotosByTrip,
  } = tallies;
  const crew = crewSubjectsAtClose(
    row.plannedDives,
    (tallies.crewByTrip.get(row.id) ?? []).map((member) => member.personId),
    (personId, checkpoint) =>
      tallies.standingCrewResult.get(`${row.id}\0${personId}\0${checkpoint}`),
  );
  const closing = rollCallCheckpoints(row.plannedDives).at(-1) ?? "departure";
  const crewIds = (tallies.crewByTrip.get(row.id) ?? []).map((member) => member.personId);
  const physicalOverlap = closeoutRoleOverlap(
    roster
      .filter((seat) => seat.tripId === row.id)
      .map((seat) => ({
        personId: seat.personId,
        confirmed: seat.identityUnconfirmedAt === null,
        sailed: countsAsSailed(seat),
        back:
          afterDiveReads.checkpoints.get(row.id)?.get(closing)?.get(seat.bookingId) === "boarded",
      })),
    crew.map((member, index) => ({
      personId: crewIds[index] ?? "",
      ashore: isRecordedAshore(closing, member.rollCall),
      back: member.rollCall?.state === "boarded",
    })),
  );
  return {
    tripId: row.id,
    title: row.title,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    booked: bookedByTrip.get(row.id) ?? 0,
    sailed: sailedByTrip.get(row.id) ?? 0,
    capacity: row.capacity,
    plannedDives: row.plannedDives,
    stage: stagesByTrip.get(row.id) ?? null,
    meetingWindows: meetingWindows.get(row.id),
    crew,
    physicalOverlap,
    loggedDives: loggedDivesByTrip.get(row.id) ?? 0,
    planChanges: (planChangesByTrip.get(row.id) ?? []).map((change) => ({
      diveNumber: change.diveNumber,
      siteName: change.siteName,
      reasonCode: change.reasonCode,
    })),
    recapShoutout: row.recapShoutout,
    recapAutoSendPaused: row.recapAutoSendPaused,
    recapAutoSendAt: row.recapAutoSendAt,
    recapFailed: (recapStateByTrip.get(row.id)?.failed ?? 0) > 0,
    recapSentAt:
      recapStateByTrip.get(row.id)?.total === recapStateByTrip.get(row.id)?.sent
        ? (recapStateByTrip.get(row.id)?.latest ?? null)
        : null,
    photos: photosByTrip.get(row.id) ?? [],
    crewPhotos: crewPhotosByTrip.get(row.id) ?? [],
  };
}

type DayTripOptions = { rehearsals?: boolean; tripId?: string };

async function dayTrips(
  db: AppDb,
  shopId: string,
  bounds: { from: Date; to: Date },
  options: DayTripOptions = {},
) {
  const rows = await closeoutTripRows(db, shopId, bounds, options);
  if (rows.length === 0) return [];
  const tripIds = rows.map((row) => row.id);
  const [
    roster,
    dockResults,
    afterDiveReads,
    photos,
    crewPhotos,
    recapDeliveries,
    crewRoster,
    crewResults,
    planChangeRows,
    loggedDiveRows,
    stagesByTrip,
    meetingWindows,
  ] = await Promise.all([
    closeoutRosterSeats(db, shopId, tripIds),
    // The crew's own word, through the manifest's departure-pinned reader. At `departure`, `not_boarded`
    // means "never left".
    listDepartureRollCallByTrip(db, shopId, tripIds),
    // A seat spoken for at sea; the two checkpoints' words mean opposite things ({@link seatSailed}).
    readAfterDiveRollCallByTrip(db, shopId, tripIds),
    listRecapPhotosForTrips(db, shopId, tripIds),
    listCrewRecapPhotosForTrips(db, shopId, tripIds),
    closeoutRecapDeliveries(db, shopId, tripIds),
    closeoutCrewAssignments(db, shopId, tripIds),
    closeoutCrewMarks(db, shopId, tripIds),
    closeoutPlanChanges(db, shopId, tripIds),
    closeoutLoggedDives(db, shopId, tripIds),
    // One batched query: a Home tap can settle a station the return buffer calls out.
    latestTripStagesByTrip(db, shopId, tripIds),
    meetingWindowsByTrip(db, shopId, tripIds),
  ]);
  // One walk, one rule per seat, so the two numbers never disagree.
  const countsAsSailed = closeoutSailedReader(dockResults, afterDiveReads);
  const bookedByTrip = new Map<string, number>();
  const sailedByTrip = new Map<string, number>();
  for (const seat of roster) {
    bookedByTrip.set(seat.tripId, (bookedByTrip.get(seat.tripId) ?? 0) + 1);
    const sailed = countsAsSailed(seat);
    if (sailed) sailedByTrip.set(seat.tripId, (sailedByTrip.get(seat.tripId) ?? 0) + 1);
  }
  const tallies: CloseoutTallies = {
    roster,
    countsAsSailed,
    afterDiveReads,
    bookedByTrip,
    sailedByTrip,
    stagesByTrip,
    meetingWindows,
    // Absence is awaiting, never accounted for (`crewIsAccountedFor`).
    crewByTrip: Map.groupBy(crewRoster, (row) => row.tripId),
    standingCrewResult: await standingCrewResults(db, crewResults, options.rehearsals),
    loggedDivesByTrip: new Map(
      loggedDiveRows.map((row) => [row.tripId, row.loggedDives ?? 0] as const),
    ),
    planChangesByTrip: Map.groupBy(planChangeRows, (change) => change.tripId),
    recapStateByTrip: recapStateByTripFrom(recapDeliveries),
    photosByTrip: Map.groupBy(photos, (photo) => photo.tripId),
    crewPhotosByTrip: Map.groupBy(crewPhotos, (photo) => photo.tripId),
  };

  return rows.map((row) => closeoutTrip(row, tallies));
}

function closeoutSailedReader(
  dockResults: Awaited<ReturnType<typeof listDepartureRollCallByTrip>>,
  reads: Awaited<ReturnType<typeof readAfterDiveRollCallByTrip>>,
) {
  return (seat: { tripId: string; bookingId: string; status: string }) => {
    const dock = dockResults.get(seat.tripId)?.get(seat.bookingId) ?? null;
    const afterDive = reads.afterDive.get(seat.tripId)?.has(seat.bookingId) === true;
    if (reads.uncertain.get(seat.tripId)?.has(seat.bookingId) && dock !== "boarded" && !afterDive)
      return false;
    return seatSailed({
      noShow: seat.status === "no_show",
      dockResult: dock,
      afterDiveResultStands: afterDive,
    });
  };
}

export async function getDayCloseout(
  db: AppDb,
  {
    shopId,
    timeZone,
    now = nowDate(),
    loadOutShop,
    day,
  }: {
    shopId: string;
    timeZone: string;
    now?: Date;
    /** Absent, tomorrow is never read. */
    loadOutShop?: TripPrepShop;
    /** A past shop day in the shop's zone; never a load-out. */
    day?: CalendarDate;
  },
): Promise<DayCloseoutState> {
  if (day !== undefined) return pastDayCloseout(db, shopId, timeZone, now, day);
  const [tripsToday, gaps, carryover] = await Promise.all([
    dayTrips(db, shopId, shopDayBounds(now, timeZone)),
    listRollCallGaps(db, shopId, now),
    demoDuskCarryover(db, shopId, timeZone, now),
  ]);
  const state = assembleDayCloseout({
    trips: tripsToday,
    gaps: oneRowPerHalf(gaps),
    timeZone,
    now,
  });
  if (carryover && !tripsToday.some((trip) => trip.tripId === carryover.tripId)) {
    state.carryover = carryover;
  }
  // Only once due (`loadOutDue`).
  if (!loadOutShop || !loadOutDue(state.departures, now)) return state;
  return {
    ...state,
    tomorrow: await readDayLoadOut(db, loadOutShop, tomorrowNoon(now, timeZone)),
  };
}

/** The prior or current day's finished dusk departure, on demo Today only. */
async function demoDuskCarryover(
  db: AppDb,
  shopId: string,
  timeZone: string,
  now: Date,
): Promise<DayCloseoutState["carryover"]> {
  // Matched in the zone that seeded the fixture, so a timezone change cannot hide the demo departure.
  const plan = demoFinishedDuskDeparture(now, DEMO_SHOP_TIMEZONE);
  if (!plan || !(await isDemoShopWithDemoOwnerOrCaptainAccount(db, shopId))) return undefined;

  const [trip] = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        eq(trips.title, AT_SEA_DUSK_TITLE),
        eq(trips.startsAt, plan.startsAt),
      ),
    )
    .limit(1);
  if (!trip) return undefined;

  const tripDay = calendarDateInTimezone(plan.startsAt, timeZone);
  const [candidate] = await dayTrips(db, shopId, shopDayBounds(plan.startsAt, timeZone), {
    tripId: trip.id,
  });
  if (!candidate) return undefined;

  const gaps = await listRollCallGaps(db, shopId, now, [trip.id], { historical: true });
  const [departure] = assembleDayCloseout({
    trips: [candidate],
    gaps: oneRowPerHalf(gaps),
    timeZone,
    now,
    shopDay: tripDay,
    historical: true,
  }).departures;
  if (departure?.status !== "all_home") return undefined;
  return assembleEveningClose([departure], now).stations[0];
}

/**
 * A past day as it stands now. A record, not a queue, so `listRollCallGaps` in `historical` mode: never
 * "all home" by age. A rehearsal is left off (ADR 20261012-rehearsal-departures).
 */
async function pastDayCloseout(
  db: AppDb,
  shopId: string,
  timeZone: string,
  now: Date,
  day: CalendarDate,
): Promise<DayCloseoutState> {
  const departures = await dayTrips(db, shopId, shopDaysBounds(day, day, timeZone), {
    rehearsals: false,
  });
  if (departures.length === 0) {
    return assembleDayCloseout({ trips: [], gaps: [], timeZone, now, shopDay: day });
  }
  const gaps = await listRollCallGaps(
    db,
    shopId,
    now,
    departures.map((trip) => trip.tripId),
    { historical: true },
  );
  return assembleDayCloseout({
    trips: departures,
    gaps: oneRowPerHalf(gaps),
    timeZone,
    now,
    shopDay: day,
    historical: true,
  });
}

/**
 * Who closed each head count, and when: the newest mark at the trip's final checkpoint, diver or crew,
 * whichever is later (diver-only while the crew is not closed). Decides no state. Ordered
 * `occurredAt, createdAt, seq` (ADR 20260815-roll-call-order-is-a-property-of-the-data); across the two
 * tables only the first two compare, and a tie goes to the diver mark.
 */
export async function listHeadCountCloses(
  db: AppDb,
  shopId: string,
  stations: readonly { tripId: string; crewClosed: boolean }[],
): Promise<Map<string, { closedAt: Date; closedBy: string }>> {
  const closes = new Map<string, { closedAt: Date; closedBy: string }>();
  if (stations.length === 0) return closes;
  const tripIds = stations.map((station) => station.tripId);
  const crewClosedTripIds = stations
    .filter((station) => station.crewClosed)
    .map((station) => station.tripId);
  const [tripRows, diverRows, crewRows] = await Promise.all([
    db
      .select({ id: trips.id, plannedDives: trips.plannedDives })
      .from(trips)
      .where(and(eq(trips.shopId, shopId), inArray(trips.id, [...tripIds]))),
    db
      .select({
        tripId: seatMarks.tripId,
        checkpoint: seatMarks.checkpoint,
        occurredAt: seatMarks.occurredAt,
        createdAt: seatMarks.createdAt,
        seq: seatMarks.seq,
        closedBy: peopleWithRemoved.fullName,
      })
      .from(seatMarks)
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        eq(peopleWithRemoved.id, seatMarks.recordedByPersonId),
      )
      .where(
        and(
          eq(seatMarks.shopId, shopId),
          inArray(seatMarks.tripId, [...tripIds]),
          ne(seatMarks.status, "cleared"),
        ),
      )
      .orderBy(...newestMarkFirst(seatMarks)),
    crewClosedTripIds.length === 0
      ? []
      : db
          .select({
            tripId: crewMarks.tripId,
            checkpoint: crewMarks.checkpoint,
            occurredAt: crewMarks.occurredAt,
            createdAt: crewMarks.createdAt,
            seq: crewMarks.seq,
            closedBy: peopleWithRemoved.fullName,
          })
          .from(crewMarks)
          .innerJoin(
            includingRemoved(peopleWithRemoved),
            eq(peopleWithRemoved.id, crewMarks.recordedByPersonId),
          )
          .where(
            and(
              eq(crewMarks.shopId, shopId),
              inArray(crewMarks.tripId, crewClosedTripIds),
              ne(crewMarks.status, "cleared"),
            ),
          )
          .orderBy(...newestMarkFirst(crewMarks)),
  ]);
  const closingCheckpoint = new Map(
    tripRows.map((trip) => [trip.id, rollCallCheckpoints(trip.plannedDives).at(-1) ?? "departure"]),
  );
  type Mark = (typeof diverRows)[number];
  const newestPerTrip = (rows: readonly Mark[]) => {
    const newest = new Map<string, Mark>();
    for (const row of rows) {
      if (row.checkpoint !== closingCheckpoint.get(row.tripId)) continue;
      if (!newest.has(row.tripId)) newest.set(row.tripId, row);
    }
    return newest;
  };
  const diverLast = newestPerTrip(diverRows);
  const crewLast = newestPerTrip(crewRows);
  const crewIsLater = (crew: Mark, diver: Mark) => compareMarkOrder(crew, diver) > 0;
  for (const tripId of new Set([...diverLast.keys(), ...crewLast.keys()])) {
    const diver = diverLast.get(tripId);
    const crew = crewLast.get(tripId);
    const last = diver && crew ? (crewIsLater(crew, diver) ? crew : diver) : (diver ?? crew);
    if (last) closes.set(tripId, { closedAt: last.occurredAt, closedBy: last.closedBy });
  }
  return closes;
}

/** The first dive with a `not_boarded` after-dive mark, even if later resolved: a past day reads as it closed. */
export async function listNotBackAfterDive(
  db: AppDb,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, number>> {
  const firstDive = new Map<string, number>();
  if (tripIds.length === 0) return firstDive;
  const rows = await db
    .select({ tripId: seatMarks.tripId, checkpoint: seatMarks.checkpoint })
    .from(seatMarks)
    .where(
      and(
        eq(seatMarks.shopId, shopId),
        inArray(seatMarks.tripId, [...tripIds]),
        eq(seatMarks.status, "not_boarded"),
        ne(seatMarks.checkpoint, "departure"),
      ),
    );
  for (const row of rows) {
    const dive = Number(/^after_dive_(\d+)$/.exec(row.checkpoint)?.[1]);
    if (!Number.isInteger(dive)) continue;
    const seen = firstDive.get(row.tripId);
    if (seen === undefined || dive < seen) firstDive.set(row.tripId, dive);
  }
  return firstDive;
}

/**
 * For the once-ever "your first boat is home" (ADR 20260827-clearwater-surface-language). Expires by
 * itself. `before` is the start of the shop's day.
 */
export async function shopHasSailedBefore(
  db: AppDb,
  shopId: string,
  before: Date,
): Promise<boolean> {
  const [row] = await db
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.shopId, shopId), eq(trips.status, "scheduled"), lt(trips.endsAt, before)))
    .limit(1);
  return Boolean(row);
}

/**
 * One day's tanks and rental pieces, each departure through the Gear tab's own checklist, so the sum and the tiles
 * agree. Null on a day with no boats.
 */
export async function readDayLoadOut(
  db: AppDb,
  shop: TripPrepShop,
  /** `tomorrowNoon` for tomorrow. */
  at: Date,
): Promise<DayLoadOutReading | null> {
  const departures = await listShopDayDepartures(db, shop.id, shop.timezone, at);
  if (departures.length === 0) return null;
  const checklists = await listPrepChecklists(
    db,
    shop,
    departures.map((departure) => departure.id),
  ).catch((error) => {
    log("day.load_out_unread", "error", {
      shopId: shop.id,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return "unread" as const;
  });
  return checklists === "unread" ? checklists : dayLoadOut([...checklists.values()]);
}

/**
 * A past day: its closeout, who closed each count, whether this staffer may open the log, and who was
 * never marked back.
 */
export async function getPastDay(
  db: AppDb,
  shop: { id: string; timezone: string },
  date: CalendarDate,
  now: Date,
) {
  const closeout = await getDayCloseout(db, {
    shopId: shop.id,
    timeZone: shop.timezone,
    now,
    day: date,
  });
  const { stations } = assembleEveningClose(closeout.departures, now);
  const [headCountCloses, notBack] = await Promise.all([
    listHeadCountCloses(
      db,
      shop.id,
      stations
        .filter((station) => station.status === "all_home")
        .map(({ tripId, crewAccountedFor }) => ({ tripId, crewClosed: crewAccountedFor })),
    ),
    listNotBackAfterDive(
      db,
      shop.id,
      stations.map((station) => station.tripId),
    ),
  ]);
  return { closeout, stations, headCountCloses, notBack };
}
