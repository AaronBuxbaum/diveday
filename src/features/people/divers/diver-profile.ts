import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { listAfterDiveRollCallByTrip, listDepartureRollCallByTrip } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { listOrdersForPerson } from "@/db/money/orders";
import { listPersonBookingPayments } from "@/db/money/payments";
import { asBoolean } from "@/db/platform/sql-values";
import {
  bookings,
  cards,
  courses,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  priorVisits,
  rentalFitProfiles,
  shops,
  tripReviews,
  tripsWithDeleted,
} from "@/db/schema/index";
import { diveDay, numberedDiveDay } from "@/db/trips/dive-days";
import { personSealFailed } from "@/db/waivers/waiver-seal-checks";
import {
  earlierReferralForOpenHold,
  getCurrentWaiverGeneration,
  getDiverMedicalFormForHold,
  getDiverWaiverChannelStates,
  getDiverWaiverRequestStatus,
  listSignedWaiversByPerson,
} from "@/db/waivers/waivers";
import { friendsBroughtBy } from "@/features/bookings/buddy-referrals";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { asLevelCard, asNitroxCard, asSpecialtyCard } from "@/lib/certifications/card-ledger";
import { minorDeclaredOnLiveUpcomingSeat } from "@/lib/people/guardian";
import { nowDate } from "@/lib/time/clock";
import { shopWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import { waiverClockInstant } from "@/lib/waivers/waivers";

const clearedBy = alias(includingRemoved(peopleWithRemoved), "no_certification_cleared_by");
const attestedBy = alias(includingRemoved(peopleWithRemoved), "adult_attested_by");
const drysuitSeenBy = alias(includingRemoved(peopleWithRemoved), "drysuit_experience_seen_by");
const levelReviewer = alias(includingRemoved(peopleWithRemoved), "level_certification_reviewer");
const levelChecker = alias(
  includingRemoved(peopleWithRemoved),
  "level_certification_agency_checker",
);
const juniorReviewer = alias(includingRemoved(peopleWithRemoved), "junior_card_reviewer");
const specialtyReviewer = alias(
  includingRemoved(peopleWithRemoved),
  "specialty_certification_reviewer",
);
const nitroxReviewer = alias(includingRemoved(peopleWithRemoved), "nitrox_certification_reviewer");

function readDiverRow(db: AppDb, shopId: string, personId: string, includeRemoved: boolean) {
  return db
    .select({
      person: peopleWithRemoved,
      clearedByName: clearedBy.fullName,
      adultAttestedByName: attestedBy.fullName,
      drysuitExperienceSeenByName: drysuitSeenBy.fullName,
      // Any release of the person failed its seal, on the read
      // that is already here: the release's door says so with no seat ahead.
      waiverSealFailed: personSealFailed(peopleWithRemoved.shopId, peopleWithRemoved.id),
    })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .leftJoin(
      clearedBy,
      and(
        eq(clearedBy.id, peopleWithRemoved.noCertificationClearedByPersonId),
        eq(clearedBy.shopId, shopId),
      ),
    )
    .leftJoin(
      drysuitSeenBy,
      and(
        eq(drysuitSeenBy.id, peopleWithRemoved.drysuitExperienceSeenByPersonId),
        eq(drysuitSeenBy.shopId, shopId),
        isNull(drysuitSeenBy.anonymizedAt),
      ),
    )
    .leftJoin(
      attestedBy,
      and(
        eq(attestedBy.id, peopleWithRemoved.adultAttestedByPersonId),
        eq(attestedBy.shopId, shopId),
        // An erased staffer is "staff", never the erasure placeholder.
        isNull(attestedBy.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(peopleWithRemoved.id, personId),
        eq(peopleWithRemoved.shopId, shopId),
        eq(personRoles.role, "diver"),
        includeRemoved
          ? isNull(peopleWithRemoved.anonymizedAt)
          : isNull(peopleWithRemoved.deletedAt),
      ),
    )
    .limit(1);
}

function readLevelCards(db: AppDb, shopId: string, personId: string) {
  return db
    .select({
      card: cards,
      reviewedByName: levelReviewer.fullName,
      juniorStatusVerifiedByName: juniorReviewer.fullName,
      agencyCheckVerdictByName: levelChecker.fullName,
    })
    .from(cards)
    .leftJoin(
      levelChecker,
      and(
        eq(levelChecker.id, cards.agencyCheckVerdictByPersonId),
        eq(levelChecker.shopId, shopId),
        isNull(levelChecker.anonymizedAt),
      ),
    )
    .leftJoin(
      levelReviewer,
      and(
        eq(levelReviewer.id, cards.reviewedByPersonId),
        eq(levelReviewer.shopId, shopId),
        // An erased staffer is "staff", never the erasure placeholder.
        isNull(levelReviewer.anonymizedAt),
      ),
    )
    .leftJoin(
      juniorReviewer,
      and(
        eq(juniorReviewer.id, cards.juniorStatusVerifiedByPersonId),
        eq(juniorReviewer.shopId, shopId),
        isNull(juniorReviewer.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(cards.kind, "level"),
        eq(cards.shopId, shopId),
        eq(cards.personId, personId),
        isNull(cards.deletedAt),
      ),
    )
    .orderBy(
      desc(cards.createdAt),
      asc(cards.agency),
      asc(cards.level),
      asc(cards.identifier),
      asc(cards.id),
    );
}

function readSpecialtyCards(db: AppDb, shopId: string, personId: string) {
  return db
    .select({ card: cards, reviewedByName: specialtyReviewer.fullName })
    .from(cards)
    .leftJoin(
      specialtyReviewer,
      and(
        eq(specialtyReviewer.id, cards.reviewedByPersonId),
        eq(specialtyReviewer.shopId, shopId),
        // An erased staffer is "staff", never the erasure placeholder.
        isNull(specialtyReviewer.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(cards.kind, "specialty"),
        eq(cards.shopId, shopId),
        eq(cards.personId, personId),
        isNull(cards.deletedAt),
      ),
    )
    .orderBy(
      desc(cards.createdAt),
      asc(cards.agency),
      asc(cards.specialty),
      asc(cards.identifier),
      asc(cards.id),
    );
}

function readNitroxCards(db: AppDb, shopId: string, personId: string) {
  return db
    .select({ card: cards, reviewedByName: nitroxReviewer.fullName })
    .from(cards)
    .leftJoin(
      nitroxReviewer,
      and(
        eq(nitroxReviewer.id, cards.reviewedByPersonId),
        eq(nitroxReviewer.shopId, shopId),
        // An erased staffer is "staff", never the erasure placeholder.
        isNull(nitroxReviewer.anonymizedAt),
      ),
    )
    .where(
      and(
        eq(cards.kind, "nitrox"),
        eq(cards.shopId, shopId),
        eq(cards.personId, personId),
        isNull(cards.deletedAt),
      ),
    )
    .orderBy(desc(cards.createdAt), asc(cards.agency), asc(cards.identifier), asc(cards.id));
}

function readStorySeats(db: AppDb, shopId: string, personId: string) {
  return (
    db
      // The diver's own stars for each seat, if they left any: one of the
      // things the story says was notable about a trip. One review per
      // booking, so the join never multiplies a row.
      .select({
        booking: bookings,
        trip: tripsWithDeleted,
        course: courses,
        reviewRating: tripReviews.rating,
        // The one dive-day rule, asked of this seat: the standing
        // line counts what the milestone and the recap count.
        numberedDiveDay: sql`${numberedDiveDay(tripsWithDeleted)}`.mapWith(asBoolean),
        // Out with the shop that day in any seat, a ride-along or a snorkel
        // included, on a seat known to be theirs: the standing line's "last
        // out", which a rider regular keeps.
        outWithShop:
          sql`(${diveDay(tripsWithDeleted)}) and ${bookings.identityUnconfirmedAt} is null`.mapWith(
            asBoolean,
          ),
      })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .leftJoin(courses, eq(courses.id, tripsWithDeleted.courseId))
      .leftJoin(
        tripReviews,
        and(eq(tripReviews.bookingId, bookings.id), eq(tripReviews.shopId, shopId)),
      )
      .where(and(eq(bookings.shopId, shopId), eq(bookings.personId, personId)))
      .orderBy(
        desc(tripsWithDeleted.startsAt),
        asc(tripsWithDeleted.title),
        asc(tripsWithDeleted.id),
      )
  );
}

/**
 * The furthest instant any upcoming seat's roster measures this release at, so the record says
 * "runs out before the trip" for the same diver the roster blocks for it, not "Signed".
 */
function furthestWaiverInstant(
  seats: Awaited<ReturnType<typeof readStorySeats>>,
  now: Date,
): Date | undefined {
  return seats.reduce<Date | undefined>((latest, { booking, trip }) => {
    if (booking.status === "cancelled" || trip.deletedAt) return latest;
    if (trip.status !== "scheduled") return latest;
    const at = waiverClockInstant({ now, startsAt: trip.startsAt, endsAt: trip.endsAt });
    return !latest || at > latest ? at : latest;
  }, undefined);
}

/**
 * One diver's whole record.
 *
 * `includeRemoved` is what makes removal reversible from the UI. A removed
 * diver's record used to 404, so the only way back was the few seconds the
 * undo toast was on screen — after that a shop owner had a person on file they
 * could neither see nor restore. Callers that drive shop work leave it off and
 * keep the old behaviour; the diver record turns it on so the page can render
 * the record with a Restore on it. `person.deletedAt` tells a caller which one
 * it got, and every surface that acts on a diver is expected to read it.
 *
 * An **erased** record is still absent either way — `anonymizeDiver` soft-deletes
 * as part of erasing, and there is no undo for that (ADR 20260802-diver-data-erasure).
 */
export async function getDiverProfile(
  db: AppDb,
  shopId: string,
  personId: string,
  options: { includeRemoved?: boolean } = {},
) {
  const [personRow] = await readDiverRow(db, shopId, personId, options.includeRemoved ?? false);
  if (!personRow) return null;

  const [
    levelCards,
    specialtyCards,
    nitroxCards,
    profile,
    bookingRows,
    personOrders,
    personBookingPayments,
    visitRows,
    signedWaivers,
    waiverTemplate,
    waiverRequest,
    waiverChannels,
    shopRows,
    staffRoleRows,
    friendsBrought,
  ] = await Promise.all([
    readLevelCards(db, shopId, personId),
    readSpecialtyCards(db, shopId, personId),
    readNitroxCards(db, shopId, personId),
    db
      .select()
      .from(rentalFitProfiles)
      .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)))
      .limit(1),
    readStorySeats(db, shopId, personId),
    listOrdersForPerson(db, shopId, personId),
    listPersonBookingPayments(db, shopId, personId),
    // History from the shop's prior system (ADR 20260725-import-prior-visits).
    // Read here and rendered on the profile only — deliberately not joined into
    // anything readiness, capacity, prep, or reporting consumes.
    db
      .select()
      .from(priorVisits)
      .where(and(eq(priorVisits.shopId, shopId), eq(priorVisits.personId, personId)))
      .orderBy(desc(priorVisits.visitedOn)),
    // The diver's signed releases *at this shop*. A waiver is signed once and
    // carries across every booking they have here, so "have they signed?" is a
    // fact about the person and the shop — read here, alongside their cards and
    // sizes, rather than reconstructed per booking by whoever needs it.
    listSignedWaiversByPerson(db, shopId, [personId]),
    getCurrentWaiverGeneration(db, shopId),
    getDiverWaiverRequestStatus(db, shopId, personId),
    getDiverWaiverChannelStates(db, shopId, personId),
    // The shop's zone, for the guardian rule: a minor's solo signature reads as
    // its own standing here rather than as "Signed" (src/lib/people/guardian.ts).
    db.select({ timezone: shops.timezone }).from(shops).where(eq(shops.id, shopId)).limit(1),
    // Whether this diver also works here: deleting them then takes them off
    // the team and away from sign-in, and the Delete control says so.
    db
      .select({ role: personRoles.role })
      .from(personRoles)
      .where(and(eq(personRoles.personId, personId), inArray(personRoles.role, [...STAFF_ROLES])))
      .limit(1),
    // Who they brought: the record's one line names it.
    friendsBroughtBy(db, shopId, personId),
  ]);
  const shopTimezone = shopRows[0]?.timezone ?? "UTC";
  const waiverNow = nowDate();
  // **The crew's standing word on each of this diver's seats** (dive-domain
  // review of the demo layer). The story decided "sailed" off the booking and
  // the trip alone, so a seat the crew marked `not_boarded` at the dock read
  // as a dive, and could be the diver's first. Read through the manifest's own
  // readers, which already apply the supersession every reader of the trail
  // applies; the rule over them is `seatSailed` (src/features/bookings/seat-sailed.ts).
  const diverTripIds = [...new Set(bookingRows.map((row) => row.trip.id))];
  const [dockResults, afterDiveResults] = await Promise.all([
    listDepartureRollCallByTrip(db, shopId, diverTripIds),
    listAfterDiveRollCallByTrip(db, shopId, diverTripIds),
  ]);

  // **A booker's "Under 18" on a seat still ahead speaks for the record**
  // (Option A): the roster for that seat already asks for the
  // guardian, so the record must not say "Signed" over the same release. A
  // date of birth on file still decides; none is ever written from the stamp.
  const minorDeclared = minorDeclaredOnLiveUpcomingSeat(
    bookingRows.map((row) => ({ ...row.booking, trip: row.trip })),
    waiverNow,
  );
  const waiver = shopWaiverStanding({
    personSignedWaivers: signedWaivers.get(personId) ?? [],
    currentTemplateVersion: waiverTemplate?.materialGeneration ?? null,
    signer: {
      dateOfBirth: personRow.person.dateOfBirth,
      minorDeclared,
      timezone: shopTimezone,
    },
    through: furthestWaiverInstant(bookingRows, waiverNow),
    now: waiverNow,
  });
  const medicalEarlierReferral =
    waiver.state === "medical_review"
      ? await earlierReferralForOpenHold(db, shopId, personId, shopTimezone)
      : null;
  const diverMedicalForm =
    waiver.state === "medical_review"
      ? await getDiverMedicalFormForHold(db, shopId, personId)
      : null;

  return {
    person: personRow.person,
    noCertificationClearedByName: personRow.clearedByName,
    /** Who said, at a split, that this diver is 18 or older (H-20261007-held-seat-split-into). */
    adultAttestedByName: personRow.adultAttestedByName,
    /** Who recorded seeing this diver dive dry; staff-observed, never a card. */
    drysuitExperienceSeenByName: personRow.drysuitExperienceSeenByName,
    /** This diver also holds a staff role at this shop. */
    holdsStaffRole: staffRoleRows.length > 0,
    /** Distinct people who booked on a link from one of this diver's recaps. */
    friendsBrought,
    certifications: levelCards.map(
      ({ card, reviewedByName, juniorStatusVerifiedByName, agencyCheckVerdictByName }) => ({
        ...asLevelCard(card),
        reviewedByName,
        juniorStatusVerifiedByName,
        agencyCheckVerdictByName,
      }),
    ),
    specialtyCertifications: specialtyCards.map(({ card, reviewedByName }) => ({
      ...asSpecialtyCard(card),
      reviewedByName,
    })),
    nitroxCertifications: nitroxCards.map(({ card, reviewedByName }) => ({
      ...asNitroxCard(card),
      reviewedByName,
    })),
    rentalFit: profile.at(0) ?? null,
    bookings: bookingRows.map((row) => ({
      ...row,
      rollCall: {
        dock: dockResults.get(row.trip.id)?.get(row.booking.id) ?? null,
        afterDive: afterDiveResults.get(row.trip.id)?.get(row.booking.id) ?? null,
      },
    })),
    orders: personOrders,
    bookingPayments: personBookingPayments,
    priorVisits: visitRows,
    /**
     * Where the diver stands with the shop's release — a code and dates, never
     * the signed medical answers, which stay on the waiver surfaces built to
     * review them.
     */
    waiver,
    /**
     * A live seat still ahead was booked as "Under 18". With no
     * date of birth on file, the record reads the release as a minor's and
     * asks the staffer for the date.
     */
    minorDeclared,
    /**
     * The earlier referral a physician's letter dated before the open one could
     * cover, for the recording form; null when nothing is held or
     * there is none.
     */
    medicalEarlierReferral,
    /**
     * The newest signed doctor's form the diver sent from the doctor's page
     * for a hold nobody has answered: which release holds it and
     * when it arrived, never the file. Null when nothing is held or none was sent.
     */
    diverMedicalForm,
    waiverRequest,
    /**
     * Some release of this diver's failed its seal check and no clean
     * signature since replaced it (`personSealFailed`): the release's door
     * reads "Changed after signing" whether or not a seat is ahead.
     */
    waiverSealFailed: personRow.waiverSealFailed,
    /**
     * What we know about each way of handing this diver's outstanding link
     * over, so the delivery buttons can wear their own last outcome instead of
     * all three claiming the same one.
     */
    waiverChannels,
  };
}
