import { eq } from "drizzle-orm";
import {
  departureNotes,
  diveNotMadeEvents,
  peopleWithRemoved,
  tripDives,
  tripHelpRequests,
  tripReadMarks,
  tripStageEvents,
} from "@/db/schema";
import { lastDayStartsAt, listDepartureNotes } from "@/db/trips/departure-notes";
import { activeCrewOn, diveNotMadeStanding } from "@/db/trips/dive-not-made";
import {
  listTripChangeEvents,
  recordSiteRunChange,
  recordTripChangeEvent,
  tripSiteRunSnapshot,
} from "@/db/trips/trip-change-events";
import { tripDetailsAreEditable, tripHasFinalHome } from "@/db/trips/trip-editability";
import { meetingWindowsByTrip } from "@/db/trips/trip-meeting-windows";
import { listCatchUpSince } from "@/db/trips/trip-read-marks";
import {
  lockTripRevisionNotificationFence,
  lockTripRevisionNotificationFences,
} from "@/db/trips/trip-revision-notification-fence";
import { boatClashes, boatClashesByTrip } from "@/db/trips/trips-clashes";
import { changeTripCrew, changeTripCrewOutcome, setTripCrew } from "@/db/trips/trips-crew";
import {
  crewBusyElsewhere,
  crewClashes,
  crewClashesByTrip,
  crewMoveConflicts,
} from "@/db/trips/trips-crew-clashes";
import {
  clearHelpRequestHelpers,
  crewsAnotherBoatThen,
  crewWithRollCallHistory,
} from "@/db/trips/trips-crew-guards";
import { countCrewDeparturesNotHome } from "@/db/trips/trips-crew-reads";
import { seatStandingCrew } from "@/db/trips/trips-crew-standing";
import { shopDayTripsWithCounts } from "@/db/trips/trips-queries";
import {
  bookedDiverLanguages,
  listTripScheduleDays,
  tripCrewSpokenLanguages,
} from "@/db/trips/trips-record-reads";
import { copyWeekFromYearBefore, departuresWeekBefore } from "@/db/trips/trips-schedule";
import { weekBoard } from "@/db/trips/trips-week-board";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import type { ShopA } from "../fixture";
import { call, type Scene, scene, takesNamedLock } from "../scene";
import { insertSeatMark } from "./boarding";
import { BLOWOUT_SCENES } from "./trips-disruptions";
import { assignCrew, fromNow, insertReachableDiver, insertScheduledTrip } from "./trips-rows";
import { SERIES_SCENES } from "./trips-series";

const YEAR_DAYS = 364;

const recordScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(48));
    await assignCrew(db, a, trip.id);
    const { booking } = await insertReachableDiver(db, a, trip.id);
    await db.insert(tripHelpRequests).values({
      shopId: a.shopId,
      tripId: trip.id,
      bookingId: booking.id,
      kind: "carry_gear",
      status: "acknowledged",
      acknowledgedAt: a.now,
      helperPersonId: a.staffId,
    });
    await insertSeatMark(db, a, {
      tripId: trip.id,
      subjectKind: "crew",
      bookingId: null,
      crewPersonId: a.staffId,
      checkpoint: "departure",
    });
    await db
      .update(peopleWithRemoved)
      .set({ spokenLanguages: ["es"] })
      .where(eq(peopleWithRemoved.id, a.staffId));
    await db.insert(departureNotes).values({
      shopId: a.shopId,
      tripId: trip.id,
      body: "Swept note",
      sentByPersonId: a.staffId,
    });
    await db.insert(diveNotMadeEvents).values({
      shopId: a.shopId,
      tripId: trip.id,
      diveNumber: 1,
      meetingDay: 0,
      word: "not_made",
      recordedByPersonId: a.staffId,
    });
    await db
      .insert(tripReadMarks)
      .values({ shopId: a.shopId, tripId: trip.id, personId: a.staffId });
    await recordTripChangeEvent(db, {
      shopId: a.shopId,
      tripId: trip.id,
      kind: "site_change",
      source: "shop",
      beforeValue: null,
      afterValue: { siteNames: "Swept reef" },
    });
    return trip;
  },
  ({ shopId, staffId }, trip, a) => [
    call(lastDayStartsAt, { shopId, tripId: trip.id }),
    call(listDepartureNotes, shopId, trip.id),
    call(activeCrewOn, { shopId, tripId: trip.id, personId: a.staffId }),
    call(diveNotMadeStanding, shopId, trip.id, nowDate()),
    call(listTripChangeEvents, shopId, trip.id),
    call(tripSiteRunSnapshot, shopId, [a.siteId]),
    call(recordTripChangeEvent, {
      shopId,
      tripId: trip.id,
      kind: "site_change",
      source: "shop",
      beforeValue: null,
      afterValue: { siteNames: "Swept wall" },
    }),
    call(recordSiteRunChange, {
      shopId,
      tripId: trip.id,
      before: { siteNames: "Swept reef" },
      after: { siteNames: "Swept wall" },
      actorPersonId: staffId,
    }),
    call(tripDetailsAreEditable, shopId, trip.id, nowDate()),
    call(meetingWindowsByTrip, shopId, [trip.id]),
    call(listCatchUpSince, { shopId, tripId: trip.id, personId: a.staffId }),
    call(listTripScheduleDays, shopId, trip.id),
    call(crewWithRollCallHistory, shopId, trip.id, [a.staffId]),
    call(clearHelpRequestHelpers, shopId, trip.id, [a.staffId]),
    call(bookedDiverLanguages, shopId, trip.id),
    call(tripCrewSpokenLanguages, shopId, trip.id),
    call(countCrewDeparturesNotHome, shopId, a.staffId),
  ],
);

const finalHomeScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(-6));
    await db.insert(tripStageEvents).values({
      shopId: a.shopId,
      tripId: trip.id,
      stage: "home",
      recordedByPersonId: a.staffId,
    });
    return trip;
  },
  ({ shopId }, trip) => [call(tripHasFinalHome, shopId, trip.id, nowDate())],
);

const clashScene = scene(
  async (db, a) => {
    const startsAt = fromNow(72);
    const trip = await insertScheduledTrip(db, a, startsAt, { boatId: a.boatId });
    const other = await insertScheduledTrip(db, a, startsAt, { boatId: a.boatId });
    await assignCrew(db, a, trip.id);
    await assignCrew(db, a, other.id);
    const spare = await insertScheduledTrip(db, a, fromNow(400));
    return { trip, other, spare, startsAt };
  },
  ({ shopId, shop, staffId }, { trip, other, spare, startsAt }, a) => {
    const days = [{ startsAt: trip.startsAt, endsAt: trip.endsAt }];
    return [
      call(boatClashesByTrip, shopId, [trip.id]),
      call(boatClashes, shopId, trip.id),
      call(crewsAnotherBoatThen, { shopId, tripId: other.id, personId: a.staffId }),
      call(crewClashes, shopId, trip.id),
      call(crewClashesByTrip, shopId, [trip.id]),
      call(
        crewMoveConflicts,
        shopId,
        other.id,
        new Date(startsAt.getTime() + 3_600_000),
        shop.timezone,
      ),
      call(changeTripCrew, shopId, spare.id, { personId: a.staffId, operation: "assign" }),
      call(changeTripCrewOutcome, shopId, spare.id, {
        personId: a.staffId,
        operation: "assign",
      }),
      call(setTripCrew, shopId, spare.id, [a.staffId]),
      takesNamedLock(lockTripRevisionNotificationFence, shopId, trip.id, "revision-write"),
      takesNamedLock(lockTripRevisionNotificationFences, shopId, [trip.id]),
      call(crewBusyElsewhere, shopId, spare.id, [a.staffId], days),
      call(seatStandingCrew, {
        shopId,
        tripId: spare.id,
        courseSession: false,
        days: [{ startsAt: spare.startsAt, endsAt: spare.endsAt }],
        crew: [{ personId: staffId, tripRole: null }],
      }),
    ];
  },
);

function copyWeek(a: ShopA) {
  const today = calendarDateInTimezone(nowDate(), a.shop.timezone);
  const monday = shiftCalendarDate(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
  return shiftCalendarDate(monday, 58 * 7);
}

const weekScene = scene(
  async (db, a) => {
    const weekStart = copyWeek(a);
    const source = shiftCalendarDate(weekStart, -YEAR_DAYS);
    const old = new Date(`${shiftCalendarDate(source, 2)}T15:00:00Z`);
    const copied = await insertScheduledTrip(db, a, old);
    await db.insert(tripDives).values({ tripId: copied.id, diveNumber: 1 });
    const soon = await insertScheduledTrip(db, a, fromNow(30));
    await insertReachableDiver(db, a, soon.id);
    return { weekStart, soon };
  },
  ({ shopId, shop }, { weekStart, soon }, a) => {
    const soonDay = calendarDateInTimezone(soon.startsAt, a.shop.timezone);
    return [
      call(departuresWeekBefore, shopId, weekStart, shop.timezone),
      call(copyWeekFromYearBefore, shopId, weekStart, shop.timezone, { actorPersonId: a.staffId }),
      call(shopDayTripsWithCounts, shopId, soonDay, shop.timezone, nowDate()),
      call(weekBoard, shopId, soonDay, shop.timezone, nowDate()),
    ];
  },
);

export const TRIPS_SCENES: readonly Scene[] = [
  recordScene,
  finalHomeScene,
  clashScene,
  weekScene,
  ...BLOWOUT_SCENES,
  ...SERIES_SCENES,
];
