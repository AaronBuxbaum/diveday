import { and, eq, getViewSelectedFields, gt, inArray, notInArray } from "drizzle-orm";
import { readCertificationEvidenceFor } from "@/db/certifications/certification-evidence";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { bookings, courses, trips } from "@/db/schema";
import {
  takenSeatCountsFor,
  tripAssignedCrewCount,
  tripBoatCapacity,
  tripBoatCertifiedPassengers,
} from "@/db/trips/trips-queries";
import { hasVerifiedCertificationAtLeast } from "@/lib/boarding/readiness";
import { seatRefusal } from "@/lib/bookings/participant-types";
import { sellableSeats } from "@/lib/safety/boat-safety";
import { nowDate } from "@/lib/time/clock";
import { courseSeatCapacity, courseSession } from "@/lib/training/course-ratios";
import { tripAdmissionsFor, tripCourseCrewCountsFor } from "./bookings";

/**
 * Could this diver book this departure from a link now (dive-domain review layer 8, F1)? The booking transaction's
 * refusals without its locks, against the scheduled time; a live booking row refuses, a reactivatable one does not.
 */
export async function departureOpenToDiver(
  db: DbExecutor,
  input: { shopId: string; tripId: string; personId: string; now?: Date },
): Promise<boolean> {
  const { shopId, tripId, personId, now } = input;
  const open = await departuresOpenToDivers(db, {
    shopId,
    tripIds: [tripId],
    personIds: [personId],
    now,
  });
  return open.get(personId)?.has(tripId) ?? false;
}

export async function departuresOpenToDivers(
  db: DbExecutor,
  input: {
    shopId: string;
    tripIds: readonly string[];
    personIds: readonly string[];
    now?: Date;
  },
): Promise<Map<string, Set<string>>> {
  const { shopId } = input;
  const now = input.now ?? nowDate();
  const personIds = [...new Set(input.personIds)];
  if (personIds.length === 0 || input.tripIds.length === 0) return new Map();
  const departures = await db
    .select({
      trip: getViewSelectedFields(trips),
      course: courses,
      certifiedPassengers: tripBoatCertifiedPassengers(trips),
      boatCapacity: tripBoatCapacity(trips),
      assignedCrew: tripAssignedCrewCount(trips),
    })
    .from(trips)
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, shopId)))
    .where(
      and(
        inArray(trips.id, [...input.tripIds]),
        eq(trips.shopId, shopId),
        eq(trips.status, "scheduled"),
        eq(trips.isPrivate, false),
        eq(trips.conditionsHold, false),
        gt(trips.startsAt, now),
      ),
    );
  if (departures.length === 0) return new Map();
  const tripIds = departures.map(({ trip }) => trip.id);
  const sessionIds = departures.flatMap(({ trip }) => (trip.courseId ? [trip.id] : []));
  const asksForACard = departures.some(({ course }) => course?.minimumCertificationLevel);

  const [seated, heldOn, crewOn, cardsOf] = await queryAll(db, [
    () =>
      db
        .select({ tripId: bookings.tripId, personId: bookings.personId })
        .from(bookings)
        .where(
          and(
            eq(bookings.shopId, shopId),
            inArray(bookings.tripId, tripIds),
            inArray(bookings.personId, personIds),
            // A cancelled row, or a no-show on a departure still ahead, can be
            // booked again (`rowCanBeReactivated`); the departure is future here.
            notInArray(bookings.status, ["cancelled", "no_show"]),
          ),
        ),
    () => takenSeatCountsFor(db, shopId, tripIds, now),
    () => tripCourseCrewCountsFor(db, shopId, sessionIds),
    () => readCertificationEvidenceFor(db, shopId, asksForACard ? personIds : []),
  ]);
  const seatedOn = Map.groupBy(seated, (row) => row.tripId);

  const seats = departures.flatMap(({ trip, course, ...boat }) => {
    const held = heldOn.get(trip.id) ?? { aboard: 0, divers: 0 };
    const capacity = sellableSeats(
      trip.capacity,
      boat.certifiedPassengers,
      boat.boatCapacity,
      boat.assignedCrew,
    );
    if (seatRefusal("diver", { ...trip, capacity }, held)) return [];
    if (trip.courseId) {
      const crew = crewOn.get(trip.id);
      if (!course || !crew || crew.instructorCount === 0) return [];
      const seatCap = courseSeatCapacity(
        courseSession(course, trip.diveMode),
        crew.instructorCount,
        crew.assistantCount,
      );
      // The students, its divers: a priced rider is a passenger.
      if (seatCap !== null && held.divers >= seatCap) return [];
    }
    const alreadyOn = new Set(seatedOn.get(trip.id)?.map((row) => row.personId));
    const level = course?.minimumCertificationLevel;
    return personIds
      .filter((personId) => !alreadyOn.has(personId))
      .filter(
        (personId) =>
          !level ||
          hasVerifiedCertificationAtLeast(cardsOf.get(personId)?.certifications ?? [], level),
      )
      .map((personId) => ({ personId, trip }));
  });
  const admissions = await tripAdmissionsFor(db, shopId, seats);
  const open = seats.filter((_, index) => admissions[index]?.admitted);
  return new Map(
    [...Map.groupBy(open, (seat) => seat.personId)].map(([personId, theirs]) => [
      personId,
      new Set(theirs.map(({ trip }) => trip.id)),
    ]),
  );
}
