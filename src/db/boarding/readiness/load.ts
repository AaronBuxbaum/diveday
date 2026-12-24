import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { DbExecutor } from "@/db/client";
import { paymentsByBooking } from "@/db/money/payments";
import { queryAll } from "@/db/platform/query-helpers";
import {
  bookings,
  cards,
  courses,
  diveSites,
  includingDeleted,
  shops,
  tripDives,
  tripRequirements,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { listCourseSeatsInTraining } from "@/db/training/certifications-in-training";
import {
  courseFormSignaturesForBookings,
  requiredCourseFormsForTrips,
} from "@/db/training/course-forms";
import { type MarkedSeat, resolveTrainingMarks } from "@/db/training/training-mark-resolve";
import {
  getCurrentWaiverGeneration,
  listSignedWaiversByPerson,
  listTripsWaiverStatuses,
} from "@/db/waivers/waivers";
import { type BookingAdvisory, depthFinding } from "@/lib/boarding/findings";
import type { ReadinessResult, SiteCertRequirement } from "@/lib/boarding/readiness";
import {
  calculateReadiness,
  combineSiteRequirements,
  noCertificationStands,
  READINESS_BLOCKERS,
  unavailableReadiness,
} from "@/lib/boarding/readiness";
import {
  isDiver,
  isHeldToMedical,
  type ParticipantType,
  participantPriceCents,
} from "@/lib/bookings/participant-types";
import { splitCardsByKind } from "@/lib/certifications/card-ledger";
import { checkDepthCeiling, diverDepthLimit } from "@/lib/certifications/depth-ceiling";
import { guardianSignatureMissing } from "@/lib/people/guardian";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { outstandingCourseForms } from "@/lib/training/course-forms";
import {
  type CourseSeatInTraining,
  courseEndedBefore,
  inTrainingBefore,
} from "@/lib/training/in-training";
import {
  type TrainingMarkState,
  trainingDiveAsksNoCardForSite,
  trainingDiveLevel,
  trainingDiveReach,
  trainingSiteAttributionKnown,
} from "@/lib/training/training-mark";
import {
  overriddenReferral,
  overriddenRefusal,
  riderMedicalHold,
} from "@/lib/waivers/medical-mark";
import { seatWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import {
  bookingRecordLapsed,
  effectiveReleaseForRiderSeat,
  effectiveWaiverForBooking,
  releaseLapseForBooking,
  waiverClockInstant,
} from "@/lib/waivers/waivers";
import { getTripMaxDepthMeters, getTripRequirements } from "./requirements";

/**
 * The single-trip form of `listTripsReadiness`, adding only the depth advisory
 * (H-20260724-certification-levels-agency-rules); one pipeline, so Today and the roster cannot disagree.
 */
export async function listTripReadiness(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
  options: ReadinessAsOf = {},
) {
  // `queryAll`, not `Promise.all`: this also runs inside `checkInBooking`'s transaction on one client (`src/db/client.ts`).
  const [rows, shopRow, tripMaxDepthMeters, tripRow] = await queryAll(db, [
    () => listTripsReadiness(db, shopId, [tripId], now, options),
    () =>
      db
        .select({ timezone: shops.timezone, depthUnit: shops.depthUnit })
        .from(shops)
        .where(eq(shops.id, shopId))
        .limit(1),
    () => getTripMaxDepthMeters(db, shopId, tripId),
    () =>
      db
        .select({ startsAt: trips.startsAt })
        .from(trips)
        .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
        .limit(1),
  ]);
  const [shop] = shopRow;
  if (!shop) throw new Error(`listTripReadiness: shop ${shopId} not found`);
  const timezone = shop.timezone;
  const depthUnit = shop.depthUnit;
  // The trip's shop-local calendar date: the junior depth band is measured on
  // the day the diver is in the water, not today.
  const tripDate = tripRow[0]?.startsAt
    ? calendarDateInTimezone(tripRow[0].startsAt, timezone)
    : null;
  return rows.map((row) => {
    const depthLimit = diverDepthLimit(
      row.certifications,
      row.specialtyCertifications,
      row.person.dateOfBirth,
      tripDate,
    );
    // An uncertified diver falls to the entry-level ceiling, but not when a certification blocker already says it; age and supervision checks stay visible.
    const certificationBlocked =
      depthLimit.basis === "no_card" &&
      row.readiness.blockers.some(
        (blocker) => READINESS_BLOCKERS[blocker.code].category === "certification",
      );

    // A snorkeler or a rider is not going to the site's depth, so a ceiling
    // has nothing to say about them — silence, not "within".
    const depth = !isDiver(row.booking.participantType)
      ? null
      : certificationBlocked && depthLimit.verificationReasons?.length
        ? ({
            status: "verification_required",
            verificationReasons: depthLimit.verificationReasons,
          } as const)
        : certificationBlocked
          ? null
          : checkDepthCeiling(tripMaxDepthMeters, depthLimit, depthUnit);
    const depthAdvisory = depthFinding(depth);
    const advisories: BookingAdvisory[] = depthAdvisory ? [depthAdvisory] : [];
    return {
      ...row,
      /** Findings at strictness zero (`src/lib/boarding/findings.ts`), e.g. the depth warning; beside `readiness`, so they never flip a diver to blocked. */
      advisories,
    };
  });
}

export async function getBookingReadiness(db: DbExecutor, shopId: string, bookingId: string) {
  const [booking] = await db
    .select({ tripId: bookings.tripId })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!booking) return null;
  const readiness = await listTripReadiness(db, shopId, booking.tripId);
  return readiness.find((row) => row.booking.id === bookingId)?.readiness ?? null;
}

/** `getBookingReadiness` for several seats in one batched pass; a seat not this shop's or not on a live roster is absent. */
export async function getBookingsReadiness(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Map<string, ReadinessResult>> {
  if (bookingIds.length === 0) return new Map();
  const seats = await db
    .select({ id: bookings.id, tripId: bookings.tripId })
    .from(bookings)
    .where(and(inArray(bookings.id, [...bookingIds]), eq(bookings.shopId, shopId)));
  const wanted = new Set(seats.map((seat) => seat.id));
  const rows = await listTripsReadiness(db, shopId, [...new Set(seats.map((seat) => seat.tripId))]);
  return new Map(
    rows.flatMap((row) => (wanted.has(row.booking.id) ? [[row.booking.id, row.readiness]] : [])),
  );
}

export type BookingReadinessDetail = {
  shop: { name: string; timezone: string };
  trip: { id: string; title: string; startsAt: Date; endsAt: Date };
  requirement: Awaited<ReturnType<typeof getTripRequirements>>;
  /**
   * The itinerary's combined site gate (`combineSiteRequirements`), or null. Kept beside `requirement` (what the shop
   * set) so a surface stating the rule takes the stricter pair (`unionRequirements`), as the engine does.
   */
  siteRequirement: SiteCertRequirement | null;
  /** This seat's kind is stated free on the departure, so it owes no payment. */
  statedFree: boolean;
  /** A standing training mark lowered the card the departure asks to nothing: the checklist says so. */
  trainingNoCardAsked: boolean;
  paidOnlyExtras: boolean;
  readiness: NonNullable<Awaited<ReturnType<typeof getBookingReadiness>>>;
};

/** The no-login readiness page's data by booking id alone (the signed link is the capability); null when anything is missing. */
export async function getBookingReadinessDetail(
  db: DbExecutor,
  bookingId: string,
): Promise<BookingReadinessDetail | null> {
  const [row] = await db
    .select({
      shopId: bookings.shopId,
      tripId: bookings.tripId,
      tripTitle: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      shopName: shops.name,
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(eq(bookings.id, bookingId))
    .limit(1);
  if (!row) return null;

  const readinessRows = await listTripReadiness(db, row.shopId, row.tripId);
  const match = readinessRows.find((entry) => entry.booking.id === bookingId);
  // A cancelled booking still resolves (so the page can say so plainly) but the
  // readiness engine only knows non-cancelled roster rows; fail closed if it's
  // gone from the roster for any other reason.
  const readiness = match?.readiness ?? unavailableReadiness();
  const requirement = match?.requirement ?? (await getTripRequirements(db, row.shopId, row.tripId));

  return {
    shop: { name: row.shopName, timezone: row.timezone },
    trip: { id: row.tripId, title: row.tripTitle, startsAt: row.startsAt, endsAt: row.endsAt },
    requirement,
    // Null on the fallback path above: a booking the roster no longer knows has
    // already fallen through to `unavailableReadiness()`, so there is no gate
    // to state either way.
    siteRequirement: match?.siteRequirement ?? null,
    statedFree: match?.statedFree ?? false,
    trainingNoCardAsked: match?.trainingNoCardAsked ?? false,
    paidOnlyExtras: match?.paidOnlyExtras ?? false, // mutation-ok: a seat with no payment already owes
    readiness,
  };
}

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

/** Whose forms a seat is asked: a standing mark's enrollment's, else the seat's own; a non-standing mark raises `training_mark_invalid`. */
function formsBookingOf(
  bookingId: string,
  tripId: string,
  mark: TrainingMarkState | undefined,
): { bookingId: string; tripId: string } {
  return mark?.valid
    ? { bookingId: mark.enrollmentBookingId, tripId: mark.enrollmentTripId }
    : { bookingId, tripId };
}

type SeatReleaseInput = Parameters<typeof releaseLapseForBooking>[0];

/**
 * The release a seat stands on, and whether it lapsed. Its clocks run at the departure's end before sailing, at now
 * once under way; cards, payment and age keep their own instants. A rider is held to the release, never its medical
 * (H-20261009-rider-snorkeler-medical). `asOf` is the departure log's alone.
 */
function seatRelease(input: {
  booking: { participantType: ParticipantType };
  bookingWaiver: SeatReleaseInput["bookingWaiver"];
  personSignedWaivers: SeatReleaseInput["personSignedWaivers"];
  currentTemplateVersion: number | null;
  now: Date;
  startsAt: Date | null;
  endsAt: Date | null;
  asOf: Date | undefined;
}) {
  const heldToMedical = isHeldToMedical(input.booking.participantType);
  const waiverNow = waiverClockInstant(input);
  const effectiveWaiver = (
    heldToMedical ? effectiveWaiverForBooking : effectiveReleaseForRiderSeat
  )({ ...input, now: waiverNow });
  const releaseLapse = releaseLapseForBooking({ ...input, heldToMedical });
  // The seat's own record read at the same waiver clock, for the roster's word
  // on a retired refusal's fresh release (`seatWaiverStanding`).
  const ownLapsed = input.bookingWaiver
    ? bookingRecordLapsed(
        input.bookingWaiver,
        input.currentTemplateVersion,
        waiverNow,
        heldToMedical,
      )
    : false;
  return { effectiveWaiver, releaseLapse, ownLapsed };
}

/** Whether the release a seat stands on was signed by a minor alone (the guardian rule). */
function seatGuardianMissing(
  effectiveWaiver: Parameters<typeof guardianSignatureMissing>[0] | null,
  signer: Parameters<typeof guardianSignatureMissing>[1],
): boolean {
  return effectiveWaiver !== null && guardianSignatureMissing(effectiveWaiver, signer);
}

/** For the departure log only: each release as it stood at boarding (`recordsAsOf`) under the terms in force at sailing (`termsAsOf`). */
export type ReadinessAsOf = {
  recordsAsOf?: (bookingId: string) => Date | undefined;
  termsAsOf?: Date;
};

/** A marked seat's course and how far it lowers (`trainingDiveReach`); a seat-level mark lowers only the default. */
function seatTrainingDive(
  plannedDives: number | null | undefined,
  siteCount: number,
  mark: TrainingMarkState | undefined,
) {
  const reach = trainingDiveReach(plannedDives, siteCount);
  return {
    siteAttributionUnknown: !trainingSiteAttributionKnown(plannedDives, siteCount),
    trainingReach: reach ?? ("site" as const),
    trainingForSite: reach ? trainingDiveLevel(mark) : null,
  };
}

/** Rows grouped by the person they belong to, in the order they came. */
function byPerson<T extends { personId: string }>(rows: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) grouped.set(row.personId, [...(grouped.get(row.personId) ?? []), row]);
  return grouped;
}

/**
 * The guardian rule's "Under 18": the seat's own booker's, a standing mark's course seat's, or any other seat of
 * theirs still ahead, since it is said about a person (fail closed). A date of birth on file still decides.
 */
function minorDeclaredOf(
  booking: { minorDeclaredAt: Date | null },
  mark: TrainingMarkState | undefined,
  /** Another of this person's seats still ahead says so (`peopleMinorDeclared`). */
  declaredOnAnotherSeat: boolean,
): boolean {
  return (
    booking.minorDeclaredAt !== null ||
    (mark?.valid === true && mark.enrollmentMinorDeclared) ||
    declaredOnAnotherSeat
  );
}

// length-ok: over the limit when the rule was set
export async function listTripsReadiness(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
  now: Date = nowDate(),
  options: ReadinessAsOf = {},
) {
  if (tripIds.length === 0) return [];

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
      () => getCurrentWaiverGeneration(db, shopId, options.termsAsOf),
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

  const bookingIds = waiverRows.map((row) => row.booking.id);
  const personIds = waiverRows.map((row) => row.person.id);
  const courseTripIds = courseRows.filter((c) => c.courseId !== null).map((c) => c.id);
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

  const currentTemplateGeneration = currentTemplate?.materialGeneration ?? null;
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
  const minorDeclared = (row: (typeof waiverRows)[number], mark: TrainingMarkState | undefined) =>
    minorDeclaredOf(row.booking, mark, minorDeclaredElsewhere.has(row.person.id));

  const certificationsByPerson = byPerson(certificationRows);
  const specialtiesByPerson = byPerson(specialtyRows);
  const courseSeatsByPerson = byPerson<CourseSeatInTraining>(courseSeatRows);
  const nitroxByPerson = byPerson(nitroxRows);

  return waiverRows.map((row) => {
    const tripId = row.booking.tripId;
    const requirement = requirementsByTrip.get(tripId) ?? null;
    const siteRequirement = siteRequirementsByTrip.get(tripId) ?? null;
    const courseRow = courseByTrip.get(tripId);
    const { siteAttributionUnknown, trainingReach, trainingForSite } = seatTrainingDive(
      courseRow?.plannedDives,
      siteRowsByTrip.get(tripId)?.length ?? 0,
      trainingMarks.get(row.booking.id),
    );
    // A kind of seat the shop states as free has no payment to clear. Read
    // off the departure's own price for that kind, never inferred from a
    // missing one (`paymentGateIsUnclearable`).
    const statedFree =
      !isDiver(row.booking.participantType) &&
      courseRow !== undefined &&
      participantPriceCents(courseRow, row.booking.participantType) === 0;
    const courseMinimumAge = courseRow?.minimumAge ?? null;
    const courseDate = courseRow?.startsAt
      ? calendarDateInTimezone(courseRow.startsAt, timezone)
      : null;

    const { effectiveWaiver, releaseLapse, ownLapsed } = seatRelease({
      booking: row.booking,
      bookingWaiver: row.waiver,
      personSignedWaivers: signedWaiversByPerson.get(row.person.id) ?? [],
      currentTemplateVersion: currentTemplateGeneration,
      now,
      startsAt: courseRow?.startsAt ?? null,
      endsAt: courseRow?.endsAt ?? null,
      asOf: options.recordsAsOf?.(row.booking.id),
    });
    const referral = overriddenReferral(
      effectiveWaiver,
      signedWaiversByPerson.get(row.person.id) ?? [],
      timezone,
    );

    const trainingMark = trainingMarks.get(row.booking.id);
    const formsBooking = formsBookingOf(row.booking.id, tripId, trainingMark);
    const requiredCourseForms = courseFormsByTrip.get(formsBooking.tripId);
    const courseForms = requiredCourseForms
      ? {
          shopId,
          bookingId: formsBooking.bookingId,
          personId: row.person.id,
          required: requiredCourseForms,
          signatures: courseFormSignatures,
          timezone,
        }
      : undefined;

    return {
      ...row,
      /** Course forms owed whatever `COURSE_FORMS_BLOCK_BOARDING` says: a blocker or a warning. */
      owedCourseForms: courseForms
        ? outstandingCourseForms({
            ...courseForms,
            signer: {
              dateOfBirth: row.person.dateOfBirth,
              minorDeclared: minorDeclared(row, trainingMark),
              timezone,
            },
          })
        : [],
      bookingWaiver: row.waiver,
      waiver: effectiveWaiver,
      /** The seat's waiver standing as a roster word; the blockers above are the gate. */
      seatWaiver: seatWaiverStanding({
        effective: effectiveWaiver,
        own: row.waiver,
        releaseLapse,
        guardianMissing: seatGuardianMissing(effectiveWaiver, {
          dateOfBirth: row.person.dateOfBirth,
          minorDeclared: minorDeclared(row, trainingMark),
          timezone,
        }),
        ownLapsed,
        sealFailed: row.personSealFailed,
      }),
      // Only this function holds both the governing record and the signed history; deriving it twice would give a safety question two answers.
      overriddenReferralAt: referral?.at ?? null,
      // The referral itself, so the roster and the manifest can link the
      // warning to it (amending H-20261007-after-physician-says-no).
      overriddenReferral: referral,
      // The physician's "no" a clean new release stands over:
      // the seat boards, and every surface warns with a link to the refusal.
      overriddenRefusal: overriddenRefusal(
        effectiveWaiver,
        signedWaiversByPerson.get(row.person.id) ?? [],
      ),
      // A rider boards on a release a medical holds (H-20261009-rider-snorkeler-medical), and the crew
      // still reads it as a "riding only" warning, from the same record the
      // rider path chose.
      riderMedicalHold: isHeldToMedical(row.booking.participantType)
        ? null
        : riderMedicalHold(effectiveWaiver, signedWaiversByPerson.get(row.person.id) ?? []),
      requirement,
      siteRequirement,
      statedFree,
      trainingSiteAttributionUnknown: siteAttributionUnknown,
      trainingNoCardAsked:
        isDiver(row.booking.participantType) &&
        trainingDiveAsksNoCardForSite(requirement, siteRequirement, trainingForSite, trainingReach),
      certifications: certificationsByPerson.get(row.person.id) ?? [],
      specialtyCertifications: specialtiesByPerson.get(row.person.id) ?? [],
      nitroxCertifications: nitroxByPerson.get(row.person.id) ?? [],
      paymentStatus: paymentByBooking.get(row.booking.id)?.status ?? null,
      paymentProvider: paymentByBooking.get(row.booking.id)?.provider ?? null,
      paidOnlyExtras: paymentByBooking.get(row.booking.id)?.paidOnlyExtras ?? false, // mutation-ok: a seat with no payment already owes
      readiness: calculateReadiness({
        requirement,
        siteRequirement,
        waiver: effectiveWaiver,
        waiverSealFailed: row.personSealFailed,
        releaseLapse,
        certifications: certificationsByPerson.get(row.person.id) ?? [],
        // Measured against this departure: only a course that finishes before
        // it sails can be the card this diver boards on.
        certificationsInTraining: courseRow
          ? inTrainingBefore(
              courseSeatsByPerson.get(row.person.id) ?? [],
              {
                id: tripId,
                startsAt: courseRow.startsAt,
              },
              now,
            )
          : [],
        // Sessions already over without a card: named on the blocker so the
        // record points at that roster. Clears nothing.
        coursesEnded: courseRow
          ? courseEndedBefore(
              courseSeatsByPerson.get(row.person.id) ?? [],
              { id: tripId, startsAt: courseRow.startsAt },
              now,
            )
          : [],
        // The diver's own "I'm not certified yet", said on their link or a
        // public form: it names why the gate is unmet, and clears nothing.
        noCertificationDeclared: noCertificationStands(row.person),
        specialtyCertifications: specialtiesByPerson.get(row.person.id) ?? [],
        nitroxCertifications: nitroxByPerson.get(row.person.id) ?? [],
        paymentStatus: paymentByBooking.get(row.booking.id)?.status ?? null,
        paidOnlyExtras: paymentByBooking.get(row.booking.id)?.paidOnlyExtras ?? false, // mutation-ok: a seat with no payment already owes
        identityUnconfirmed: row.booking.identityUnconfirmedAt !== null,
        courseMinimumAge,
        courseDate,
        dateOfBirth: row.person.dateOfBirth,
        // The booker's "Under 18" on this seat, for the guardian rule alone.
        minorDeclared: minorDeclared(row, trainingMark),
        // The guardian rule measures the diver's age on the shop-local day
        // they signed (src/lib/people/guardian.ts), so the engine needs the zone.
        timezone,
        // What this seat is doing aboard: a snorkeler or a rider is asked for
        // no card (ADR 20261007-participant-types).
        participantType: row.booking.participantType,
        statedFree,
        courseForms,
        trainingMarkInvalid: trainingMark !== undefined && !trainingMark.valid,
        // A standing mark with the course's instructor aboard takes the
        // course's own minimum level.
        trainingDive: trainingForSite,
        trainingDiveReach: trainingReach,
        now,
      }),
    };
  });
}
