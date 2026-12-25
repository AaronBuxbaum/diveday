import type { AppDb } from "@/db/client";
import {
  acknowledgeCrewAway,
  clearCrewAwayAcknowledgements,
  crewAwayAcknowledgedAt,
  listCrewAwayAcknowledgements,
  withdrawCrewAwayAcknowledgement,
} from "@/db/crew-and-boats/crew-away-acknowledgements";
import {
  countPendingCrewNotices,
  flushUrgentCrewNotices,
  previewCrewNotices,
} from "@/db/crew-and-boats/crew-notices";
import {
  decideCrewAssignmentRequest,
  decideCrewAvailabilityBlock,
  listCrewAssignmentRequests,
  listCrewAvailabilityBlocks,
  listPendingTimeOff,
  readStaffingWeekAway,
  recordCrewAvailabilityBlock,
  requestCrewAssignment,
  tripRatioGapNeedsInstructor,
} from "@/db/crew-and-boats/crew-requests";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import {
  crewHaveScheduledShifts,
  crewWithScheduledShifts,
} from "@/db/crew-and-boats/crew-shift-scheduling";
import {
  crewAssignmentRequests,
  crewAvailabilityBlocks,
  crewAwayAcknowledgements,
  crewNotices,
  staffShifts,
  tripAssignments,
} from "@/db/schema";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { insertBooking, insertCourse, insertPerson, insertStaff, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene, takesNamedLock } from "../scene";
import { fromNow, insertScheduledTrip } from "./trips-rows";

const ORIGIN = "https://swept.example.com";
const OVER_ONE_INSTRUCTOR = 24;

const insertCrew = (db: AppDb, a: ShopA) =>
  insertStaff(db, a.shopId, ["instructor"], { fullName: "Swept Instructor" });

async function insertAwayCrew(db: AppDb, a: ShopA) {
  const trip = await insertScheduledTrip(db, a, fromNow(5));
  const crew = await insertCrew(db, a);
  await db.insert(tripAssignments).values({ shopId: a.shopId, tripId: trip.id, personId: crew.id });
  const day = calendarDateInTimezone(trip.startsAt, a.shop.timezone);
  await db.insert(crewAvailabilityBlocks).values({
    shopId: a.shopId,
    personId: crew.id,
    startsOn: day,
    endsOn: day,
    note: "Swept leave",
    createdByPersonId: a.staffId,
  });
  return { trip, crew, day };
}

const awayScene = scene(
  async (db, a) => {
    const away = await insertAwayCrew(db, a);
    const acknowledged = await insertAwayCrew(db, a);
    await db.insert(crewAwayAcknowledgements).values({
      shopId: a.shopId,
      tripId: acknowledged.trip.id,
      personId: acknowledged.crew.id,
      acknowledgedByPersonId: a.staffId,
    });
    return { away, acknowledged };
  },
  ({ shopId, staffId }, { away, acknowledged }) => {
    const seat = {
      shopId,
      tripId: acknowledged.trip.id,
      personId: acknowledged.crew.id,
      actorPersonId: staffId,
    };
    return [
      call(acknowledgeCrewAway, {
        shopId,
        tripId: away.trip.id,
        personId: away.crew.id,
        actorPersonId: staffId,
      }),
      call(withdrawCrewAwayAcknowledgement, seat),
      call(clearCrewAwayAcknowledgements, { shopId, tripId: acknowledged.trip.id }),
      call(crewAwayAcknowledgedAt, shopId, [acknowledged.trip.id]),
      call(listCrewAwayAcknowledgements, shopId, acknowledged.trip.id),
    ];
  },
);

const noticeScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(5));
    const crew = await insertCrew(db, a);
    await db
      .insert(tripAssignments)
      .values({ shopId: a.shopId, tripId: trip.id, personId: crew.id });
    await db
      .insert(crewNotices)
      .values({ shopId: a.shopId, tripId: trip.id, personId: crew.id, change: "assigned" });
    return { trip, crew };
  },
  ({ shopId }, { trip, crew }) => [
    call(flushUrgentCrewNotices, { shopId, tripIds: [trip.id], origin: ORIGIN }),
    call(previewCrewNotices, { shopId, personId: crew.id, origin: ORIGIN }),
    call(countPendingCrewNotices, shopId, crew.id),
  ],
);

const requestScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(60));
    const asking = await insertCrew(db, a);
    const waiting = await insertCrew(db, a);
    const [request] = await db
      .insert(crewAssignmentRequests)
      .values({ shopId: a.shopId, tripId: trip.id, personId: waiting.id })
      .returning();
    if (!request) throw new Error("no crew request");
    const day = calendarDateInTimezone(trip.startsAt, a.shop.timezone);
    const [block] = await db
      .insert(crewAvailabilityBlocks)
      .values({
        shopId: a.shopId,
        personId: waiting.id,
        startsOn: day,
        endsOn: day,
        note: "Swept leave",
        status: "pending",
        createdByPersonId: waiting.id,
      })
      .returning();
    if (!block) throw new Error("no time off");
    return { trip, asking, waiting, request, block, day };
  },
  ({ shopId, staffId }, { trip, asking, waiting, request, block, day }, a) => {
    const range = { from: day, to: day };
    return [
      call(listCrewAssignmentRequests, shopId, [trip.id]),
      call(requestCrewAssignment, {
        shopId,
        tripId: trip.id,
        personId: asking.id,
        actorPersonId: asking.id,
      }),
      call(decideCrewAssignmentRequest, {
        shopId,
        requestId: request.id,
        decision: "approved",
        decidedByPersonId: staffId,
        canManageRoster: true,
      }),
      call(listCrewAvailabilityBlocks, shopId, range, {
        personId: a.staffId,
        canReadCrewAwayNote: true,
      }),
      call(readStaffingWeekAway, shopId, range, waiting.id),
      call(listPendingTimeOff, shopId, day),
      call(recordCrewAvailabilityBlock, {
        shopId,
        personId: waiting.id,
        actorPersonId: staffId,
        canManageRoster: true,
        startsOn: day,
        endsOn: day,
      }),
      call(decideCrewAvailabilityBlock, {
        shopId,
        blockId: block.id,
        decision: "approved",
        decidedByPersonId: staffId,
        canManageRoster: true,
      }),
    ];
  },
);

const ratioScene = scene(
  async (db, a) => {
    const course = await insertCourse(db, { shopId: a.shopId, isIntroCourse: true });
    const trip = await insertTrip(db, a.shopId, {
      courseId: course.id,
      capacity: OVER_ONE_INSTRUCTOR,
    });
    const crew = await insertCrew(db, a);
    await db
      .insert(tripAssignments)
      .values({ shopId: a.shopId, tripId: trip.id, personId: crew.id, tripRole: "instructor" });
    for (let seat = 0; seat < OVER_ONE_INSTRUCTOR; seat += 1) {
      const diver = await insertPerson(db, a.shopId);
      await insertBooking(db, { shopId: a.shopId, tripId: trip.id, personId: diver.id });
    }
    return trip;
  },
  ({ shopId }, trip) => [call(tripRatioGapNeedsInstructor, shopId, trip.id)],
);

const shiftScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(80));
    const crew = await insertCrew(db, a);
    await db.insert(staffShifts).values({
      shopId: a.shopId,
      personId: crew.id,
      startsAt: new Date(trip.startsAt.getTime() - 3_600_000 * 2),
      endsAt: new Date(trip.endsAt.getTime() + 3_600_000 * 2),
    });
    return { trip, crew };
  },
  ({ shopId }, { trip, crew }) => [
    call(crewHaveScheduledShifts, shopId, trip, [crew.id]),
    call(
      crewWithScheduledShifts,
      shopId,
      [{ startsAt: trip.startsAt, endsAt: trip.endsAt }],
      [crew.id],
    ),
  ],
);

export const CREW_AND_BOATS_SCENES: readonly Scene[] = [
  scene(
    async () => {},
    ({ shopId }) => [takesNamedLock(lockCrewSchedule, shopId, "crew")],
  ),
  awayScene,
  noticeScene,
  requestScene,
  ratioScene,
  shiftScene,
];
