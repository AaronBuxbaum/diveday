import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { DbExecutor } from "@/db/client";
import { paymentsByBooking } from "@/db/money/payments";
import { queryAll } from "@/db/platform/query-helpers";
import {
  type bookings,
  cards,
  courses,
  diveSites,
  shops,
  tripDives,
  tripRequirements,
  trips,
} from "@/db/schema";
import { listCourseSeatsInTraining } from "@/db/training/certifications-in-training";
import { courseFormSignaturesForBookings } from "@/db/training/course-forms-enrollment";
import { requiredCourseFormsForTrips } from "@/db/training/course-forms-requirements";
import { type MarkedSeat, resolveTrainingMarks } from "@/db/training/training-mark-resolve";
import {
  getCurrentWaiverGeneration,
  listSignedWaiversByPerson,
  listTripsWaiverStatuses,
} from "@/db/waivers/waivers";
import { combineSiteRequirements, type SiteCertRequirement } from "@/lib/boarding/readiness";
import { splitCardsByKind } from "@/lib/certifications/card-ledger";
import type { CourseSeatInTraining } from "@/lib/training/in-training";

/** Seats with a training mark; a seat whose departure `courseByTrip` lacks reads as a course seat, which the rule refuses. */
function markedSeatsOf(
  rows: readonly { booking: typeof bookings.$inferSelect; person: { id: string } }[],
  courseByTrip: ReadonlyMap<string, { courseId: string | null; startsAt: Date }>,
): MarkedSeat[] {
  const seats: MarkedSeat[] = [];
  for (const { booking, person } of rows) {
    if (booking.trainingEnrollmentBookingId === null) continue;
    const trip = courseByTrip.get(booking.tripId);
    seats.push({
      bookingId: booking.id,
      tripId: booking.tripId,
      enrollmentBookingId: booking.trainingEnrollmentBookingId,
      seat: {
        personId: person.id,
        participantType: booking.participantType,
        onCourseSession: !trip || trip.courseId !== null,
        departureStartsAt: trip?.startsAt ?? new Date(0),
      },
    });
  }
  return seats;
}

/** Rows grouped by the person they belong to, in the order they came. */
function byPerson<T extends { personId: string }>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) grouped.set(row.personId, [...(grouped.get(row.personId) ?? []), row]);
  return grouped;
}

/** What each departure asks: its requirements, its sites' gates, its course, the shop's zone and terms. */
export async function readTripTerms(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
  termsAsOf: Date | undefined,
) {
  const [requirements, siteRequirements, waiverRows, currentTemplate, shopRow, courseRows] =
    await queryAll(db, [
      () =>
        db
          .select()
          .from(tripRequirements)
          .where(
            and(eq(tripRequirements.shopId, shopId), inArray(tripRequirements.tripId, tripIds)),
          ),
      // Every site every trip visits (every `trip_dives` row) — see
      // `tripVisitedSites`; `dive_sites.shop_id` is re-proven here.
      () =>
        db
          .select({
            tripId: trips.id,
            minimumCertificationLevel: diveSites.minimumCertificationLevel,
            requiredSpecialties: diveSites.requiredSpecialties,
            requiresNitrox: diveSites.requiresNitrox,
          })
          .from(trips)
          .innerJoin(
            diveSites,
            sql`${diveSites.id} in (
            select ${tripDives.diveSiteId} from ${tripDives} where ${tripDives.tripId} = ${trips.id}
          )`,
          )
          .where(
            and(inArray(trips.id, tripIds), eq(trips.shopId, shopId), eq(diveSites.shopId, shopId)),
          ),
      () => listTripsWaiverStatuses(db, shopId, tripIds),
      // The live terms; for the departure log, the ones the boat left under
      () => getCurrentWaiverGeneration(db, shopId, termsAsOf),
      () =>
        db.select({ timezone: shops.timezone }).from(shops).where(eq(shops.id, shopId)).limit(1),
      () =>
        db
          .select({
            id: trips.id,
            startsAt: trips.startsAt,
            endsAt: trips.endsAt,
            courseId: trips.courseId,
            plannedDives: trips.plannedDives,
            minimumAge: courses.minimumAge,
            priceCents: trips.priceCents,
            snorkelerPriceCents: trips.snorkelerPriceCents,
            riderPriceCents: trips.riderPriceCents,
          })
          .from(trips)
          .leftJoin(courses, eq(courses.id, trips.courseId))
          .where(and(inArray(trips.id, tripIds), eq(trips.shopId, shopId))),
    ]);

  const [shop] = shopRow;
  if (!shop) throw new Error(`listTripsReadiness: shop ${shopId} not found`);
  const timezone = shop.timezone;

  const requirementsByTrip = new Map(requirements.map((r) => [r.tripId, r]));
  // A fold, not `new Map(rows.map(...))`: the join returns one row per site a
  // trip visits, so building the map by construction would be last-write-wins
  // and would silently drop every site but one.
  const siteRowsByTrip = new Map<string, SiteCertRequirement[]>();
  for (const sr of siteRequirements) {
    const current = siteRowsByTrip.get(sr.tripId) ?? [];
    current.push({
      minimumCertificationLevel: sr.minimumCertificationLevel,
      requiredSpecialties: sr.requiredSpecialties,
      requiresNitrox: sr.requiresNitrox,
    });
    siteRowsByTrip.set(sr.tripId, current);
  }
  const siteRequirementsByTrip = new Map<string, SiteCertRequirement | null>(
    [...siteRowsByTrip].map(([tripId, sites]) => [tripId, combineSiteRequirements(sites)]),
  );
  const courseByTrip = new Map(courseRows.map((c) => [c.id, c]));
  return {
    timezone,
    waiverRows,
    currentTemplateGeneration: currentTemplate?.materialGeneration ?? null,
    requirementsByTrip,
    siteRowsByTrip,
    siteRequirementsByTrip,
    courseByTrip,
  };
}

export type TripTerms = Awaited<ReturnType<typeof readTripTerms>>;

export type SeatRow = TripTerms["waiverRows"][number];

export type SeatEvidence = Awaited<ReturnType<typeof readSeatEvidence>>;

/** What each seat on those departures holds: cards, signed releases, payments, course forms, training marks. */
export async function readSeatEvidence(
  db: DbExecutor,
  shopId: string,
  { waiverRows, courseByTrip }: TripTerms,
  now: Date,
) {
  const bookingIds = waiverRows.map((row) => row.booking.id);
  const personIds = waiverRows.map((row) => row.person.id);
  const courseTripIds = [...courseByTrip.values()]
    .filter((c) => c.courseId !== null)
    .map((c) => c.id);
  // One wave after the roster; course forms and signatures chain so a fun-dive render pays nothing for them (ADR 20261008-course-forms, `staff-render-cost.test.ts`). `queryAll`, so a transaction runs them in turn.
  const evidence = () =>
    queryAll(db, [
      // One read of the ledger, every kind, sorted by
      // `splitCardsByKind` into the three lists the gates take.
      () =>
        db
          .select()
          .from(cards)
          .where(
            and(
              eq(cards.shopId, shopId),
              inArray(cards.personId, personIds),
              isNull(cards.deletedAt),
            ),
          )
          .then(splitCardsByKind),
      () => listSignedWaiversByPerson(db, shopId, personIds),
      () => listCourseSeatsInTraining(db, shopId, personIds),
    ]);
  const noEvidence: Awaited<ReturnType<typeof evidence>> = [splitCardsByKind([]), new Map(), []];
  // Seats staff marked as a training dive: read only when a
  // mark exists, so an ordinary fun dive still pays nothing here.
  const markedSeats = markedSeatsOf(waiverRows, courseByTrip);
  const [
    paymentByBooking,
    [courseFormsByTrip, courseFormSignatures, trainingMarks],
    [
      {
        certifications: certificationRows,
        specialtyCertifications: specialtyRows,
        nitroxCertifications: nitroxRows,
      },
      signedWaiversByPerson,
      courseSeatRows,
    ],
  ] = await queryAll(db, [
    () => paymentsByBooking(db, shopId, bookingIds),
    async () => {
      const marks = await resolveTrainingMarks(db, shopId, markedSeats);
      const enrollments = [...marks.values()].filter((mark) => mark.valid);
      const forms = await requiredCourseFormsForTrips(
        db,
        shopId,
        [...new Set([...courseTripIds, ...enrollments.map((mark) => mark.enrollmentTripId)])],
        now,
      );
      const signatures =
        forms.size === 0
          ? []
          : await courseFormSignaturesForBookings(db, shopId, [
              ...bookingIds,
              ...enrollments.map((mark) => mark.enrollmentBookingId),
            ]);
      return [forms, signatures, marks] as const;
    },
    () => (personIds.length === 0 ? Promise.resolve(noEvidence) : evidence()),
  ]);

  // Only where it can change the answer: no date on file, no stamp of its own.
  const minorDeclaredElsewhere = await peopleMinorDeclared(db, {
    shopId,
    personIds: waiverRows
      .filter((row) => row.person.dateOfBirth === null && row.booking.minorDeclaredAt === null)
      .map((row) => row.person.id),
    now,
    seats: [
      ...new Map(
        waiverRows.flatMap((row) => row.minorDeclaredSeats).map((seat) => [seat.bookingId, seat]),
      ).values(),
    ],
  });
  return {
    paymentByBooking,
    courseFormsByTrip,
    courseFormSignatures,
    trainingMarks,
    signedWaiversByPerson,
    minorDeclaredElsewhere,
    certificationsByPerson: byPerson(certificationRows),
    specialtiesByPerson: byPerson(specialtyRows),
    courseSeatsByPerson: byPerson<CourseSeatInTraining>(courseSeatRows),
    nitroxByPerson: byPerson(nitroxRows),
  };
}
