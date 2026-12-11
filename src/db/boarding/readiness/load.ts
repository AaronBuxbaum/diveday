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
  peopleWithRemoved,
  shops,
  tripDives,
  tripRequirements,
  trips,
} from "@/db/schema";
import { listCourseSeatsInTraining } from "@/db/training/certifications-in-training";
import {
  courseFormSignaturesForBookings,
  requiredCourseFormsForTrips,
} from "@/db/training/course-forms";
import { type MarkedSeat, resolveTrainingMarks } from "@/db/training/training-mark-resolve";
import { liveTrip } from "@/db/trips/trips-live";
import {
  getCurrentWaiverGeneration,
  listSignedWaiversByPerson,
  listTripsWaiverStatuses,
} from "@/db/waivers/waivers";
import { type BookingAdvisory, depthFinding } from "@/lib/boarding/findings";
import type { ReadinessResult, SiteCertRequirement } from "@/lib/boarding/readiness";
import {
  BLOCKER_CATEGORY,
  calculateReadiness,
  combineSiteRequirements,
  noCertificationStands,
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
  bookingRecordLapsed,
  effectiveReleaseForRiderSeat,
  effectiveWaiverForBooking,
  overriddenReferral,
  overriddenRefusal,
  releaseLapseForBooking,
  riderMedicalHold,
  seatWaiverStanding,
  waiverClockInstant,
} from "@/lib/waivers/waivers";
import { getTripMaxDepthMeters, getTripRequirements } from "./requirements";

/**
 * The exact same result drives staff rosters today and diver/manifest views
 * later. The single-trip form of `listTripsReadiness`: it delegates the whole
 * evidence pipeline to the batched implementation and adds only the depth
 * advisory (H-20260724-certification-levels-agency-rules), which the roster and manifest read but the multi-trip
 * surfaces don't. One pipeline, not two — a readiness input added to a
 * separate single-trip copy and not the batch (or vice versa) would let Today
 * and the trip roster disagree about who is blocked.
 */
export async function listTripReadiness(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
  options: ReadinessAsOf = {},
) {
  // `queryAll`, not `Promise.all`: this reader runs both on the pool (every
  // roster and manifest render) and inside `checkInBooking`'s transaction,
  // where a `Promise.all` is concurrent queries on one pinned client. See its
  // comment in `src/db/client.ts`.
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
        .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip()))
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
    // An uncertified diver falls to the entry-level ceiling rather than to
    // silence — on a trip with no `minimum_certification_level` (a DSD session,
    // an all-levels charter) nothing else says a word about them. But when a
    // certification blocker *is* already raised, the numeric no-card line
    // would repeat it. Keep age and supervision verification visible even
    // then: those questions are not answered by a missing-card blocker.
    const certificationBlocked =
      depthLimit.basis === "no_card" &&
      row.readiness.blockers.some((blocker) => BLOCKER_CATEGORY[blocker.code] === "certification");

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
    return {
      ...row,
      /**
       * What this seat's readiness does not say: findings at strictness zero
       * (`src/lib/boarding/findings.ts`). Today, whether the deepest site on this trip
       * goes past what this diver's card (and junior age band) is trained for
       * (H-20260724-certification-levels-agency-rules, a **warning, not a
       * block**). A sibling list of `readiness`, never inside it, so nothing
       * here can flip a `ready` diver to `blocked`.
       */
      advisories: depthAdvisory ? [depthAdvisory] : ([] as BookingAdvisory[]),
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

/**
 * `getBookingReadiness` for several seats at once, in one pass of the batched
 * pipeline (`listTripsReadiness`) instead of one whole-roster read per seat
 * (a diver record on a long package). The same `readiness` each
 * seat's roster row carries, so a page reading this cannot disagree with the
 * boat. A seat that is not this shop's, or not on a live roster, is absent.
 */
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
  person: { fullName: string };
  requirement: Awaited<ReturnType<typeof getTripRequirements>>;
  /**
   * The gate the trip's *itinerary* adds — every site it visits folded into
   * one (`combineSiteRequirements`), or null when no site demands anything.
   *
   * Carried beside `requirement` rather than pre-merged into it because the two
   * answer different questions: `requirement` is what the shop set on this
   * departure, and callers that state the rule to a diver want the stricter of
   * the pair (`unionRequirements`). The readiness engine already composes
   * both; without this, a surface naming the required level off `requirement`
   * alone would understate a gate the site imposes and the engine enforces.
   */
  siteRequirement: SiteCertRequirement | null;
  /** This seat's kind is stated free on the departure, so it owes no payment. */
  statedFree: boolean;
  /** A standing training mark lowered the card the departure asks to nothing: the checklist says so. */
  trainingNoCardAsked: boolean;
  readiness: NonNullable<Awaited<ReturnType<typeof getBookingReadiness>>>;
  cancelled: boolean;
};

/**
 * Everything the no-login diver readiness page needs, keyed only by a booking
 * id (the signed link is the capability, so there is no shop scope to pass).
 * Fails closed to null when the booking, trip, or shop is missing.
 */
export async function getBookingReadinessDetail(
  db: DbExecutor,
  bookingId: string,
): Promise<BookingReadinessDetail | null> {
  const [row] = await db
    .select({
      shopId: bookings.shopId,
      tripId: bookings.tripId,
      status: bookings.status,
      tripTitle: trips.title,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      personName: peopleWithRemoved.fullName,
      shopName: shops.name,
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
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
    person: { fullName: row.personName },
    requirement,
    // Null on the fallback path above: a booking the roster no longer knows has
    // already fallen through to `unavailableReadiness()`, so there is no gate
    // to state either way.
    siteRequirement: match?.siteRequirement ?? null,
    statedFree: match?.statedFree ?? false,
    trainingNoCardAsked: match?.trainingNoCardAsked ?? false,
    readiness,
    cancelled: row.status === "cancelled",
  };
}

/**
 * The seats on these rows that carry a training mark, as the
 * resolver reads them. A seat whose departure `courseByTrip` lacks is read as
 * a course seat, which the rule refuses: never a mark that stands.
 */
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

/**
 * Whose forms a seat is asked, and whose records satisfy them: a training
 * mark that stands is its enrollment's (`signatureSatisfies` is keyed on that
 * booking), anything else is the seat's own. A mark that does not stand asks
 * nothing here; it raises `training_mark_invalid` instead.
 */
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
 * **The release a seat stands on, and whether it lapsed**, for
 * {@link listTripsReadiness}.
 *
 * **The release's clocks run at the departure**: while the trip
 * has not started, at its end; once under way, at now. The night-before
 * roster, Today and the reminder then agree with the dock, a night dive's
 * release that lapses mid-dive blocks before it sails, and a liveaboard guest
 * on day two reads at now. Cards, payment and age keep their own instants.
 *
 * A rider is held to the release and never to its medical (H-20261009-rider-snorkeler-medical), so a hold
 * does not outrank their signatures and a held record is a signed one — read
 * only while it is itself current, never the hold's own standing. `asOf` is
 * the departure log's alone.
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

/**
 * **Reading a roster as it stood, for the departure log only**.
 * Live readers pass nothing and see every record however fresh. The log reads
 * each seat's release as it stood when that diver boarded (`recordsAsOf`, by
 * booking id) and the release terms in force when the boat left (`termsAsOf`).
 */
export type ReadinessAsOf = {
  recordsAsOf?: (bookingId: string) => Date | undefined;
  termsAsOf?: Date;
};

/**
 * **A marked seat's course, and how far it lowers on this departure**
 * (`trainingDiveReach`). A seat-level mark cannot
 * name one of several planned dives: there it lowers only the default, and
 * nothing where the departure is neither one dive at one site nor a charter
 * of several.
 */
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
 * The guardian rule's "Under 18" for a seat: its own booker's, or — on a seat
 * whose training mark stands — the course seat's too, so the charter and the
 * enrollment never disagree about whether a parent signs (fail closed).
 *
 * **Or any other seat of theirs still ahead.** "Under 18" is said about a
 * person. A child ticked on Saturday's seat and added to Sunday's by the desk,
 * or booked again with the box missed, signed alone on Sunday's link and
 * boarded, while Saturday's roster held the same release for a guardian. The
 * person-scoped readers already took any standing seat's word (Option A); a second seat now does
 * too. A date of birth on file still decides.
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
            and(
              inArray(trips.id, tripIds),
              eq(trips.shopId, shopId),
              eq(diveSites.shopId, shopId),
              liveTrip(),
            ),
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
          .where(and(inArray(trips.id, tripIds), eq(trips.shopId, shopId), liveTrip())),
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
  // **One wave after the roster**: the
  // payments, the course forms and the evidence each take only ids the first
  // read returned, so none waits on another. They used to run as three steps,
  // and every surface sharing this pass — the badge, Today, the roster,
  // `/ready` — paid each one.
  //
  // The forms each course session asks its students to sign, and every
  // signature on these seats (ADR 20261008-course-forms), chained so the
  // signatures read is still skipped while no session here asks for a form,
  // and both are skipped when no trip here is a course session: a fun-dive
  // render pays nothing for forms (`staff-render-cost.test.ts`).
  //
  // `queryAll`, not `Promise.all`: inside `checkInBooking`'s transaction these
  // run one after another on its one client (`./query-helpers`).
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
      /**
       * The course forms this seat still owes, whatever
       * `COURSE_FORMS_BLOCK_BOARDING` says — the rosters show them either way,
       * as a blocker while the switch blocks and as a warning when it does not.
       */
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
      /**
       * Where the seat's waiver stands, in the one word list, for the roster:
       * `lapsed` and `guardian_missing` as the diver record says
       * them, and the desk's next step on a retired refusal. A word only; the
       * blockers above are the gate.
       */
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
      // Carried on the row because the manifest needs it and only this function
      // holds both halves — the governing record and the diver's whole signed
      // history. Deriving it a second time downstream from one of the two would
      // be a second answer to a safety question.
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
