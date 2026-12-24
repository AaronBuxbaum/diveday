import { and, asc, eq, getTableColumns, isNull } from "drizzle-orm";
import { sortBuddyMemberRowsByTeam } from "@/db/boarding/buddy-team-reads";
import { splitRollCallRows } from "@/db/boarding/roll-call-subject";
import type { AppTransaction } from "@/db/client";
import {
  bookingReferrals,
  bookings,
  crewAssignmentRequests,
  crewAvailabilityBlocks,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  recapPulses,
  reviewModerationEvents,
  reviewReplies,
  shops,
  staffShifts,
  tripAssignments,
  tripDives,
  tripRecapPhotos,
  tripReviews,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import type { fieldGuideCardsIn } from "@/i18n/marine-life-labels";
import { isUnsightedSelfDeclaration } from "@/lib/boarding/readiness";
import { readDepartureAuditExportContext } from "./departure-audit";
import { readScoped, type ShopExportScope } from "./scoped-read";
import { loadCardExportRows, readPersonalInstrumentHistory } from "./shared-context";
import { readTipRows } from "./tables";

/** Crew credentials and incident reports with people and notes (ADR 20261012-incident-reports), shop bundle only. */
async function readDepartureRecords(tx: AppTransaction, scope: ShopExportScope) {
  return {
    executedDiveRows: await readScoped(tx, "executedDives", scope),
    sightingRows: await readScoped(tx, "tripSightings", scope),
    conservationRows: await readScoped(tx, "tripConservation", scope),
  };
}

async function readSafetyRecordRows(tx: AppTransaction, scope: ShopExportScope) {
  return {
    staffCredentialRows: await readScoped(tx, "staffCredentials", scope),
    staffCredentialHistoryRows: await readScoped(tx, "staffCredentialHistory", scope),
    incidentReportRows: await readScoped(tx, "incidentReports", scope),
    incidentRecipientRows: await readScoped(tx, "incidentAlertRecipients", scope),
    incidentPersonRows: await readScoped(tx, "incidentReportPeople", scope),
    incidentAddendumRows: await readScoped(tx, "incidentReportAddenda", scope),
  };
}

/** Checklist lines and taps, boat safety snapshots, and noted snags per departure. */
async function readDepartureCheckRows(tx: AppTransaction, scope: ShopExportScope) {
  const checklistItemRows = await readScoped(tx, "preDepartureChecklistItems", scope);
  return {
    checklistItemRows,
    checklistItemLabel: new Map(checklistItemRows.map((row) => [row.id, row.label])),
    checklistEventRows: await readScoped(tx, "preDepartureCheckEvents", scope),
    deckCountRows: await readScoped(tx, "rollCallDeckCounts", scope),
    diveParticipationRows: await readScoped(tx, "diveParticipationNotes", scope),
    boatSafetySnapshotRows: await readScoped(tx, "departureBoatSafetySnapshots", scope),
    boatSnagRows: await readScoped(tx, "boatSnags", scope),
    courseElearningCodeRows: await readScoped(tx, "courseElearningCodes", scope),
  };
}

async function readSeriesRecordRows(tx: AppTransaction, scope: ShopExportScope) {
  const seriesRows = await readScoped(tx, "tripSeries", scope);
  return {
    seriesRows,
    seriesTitle: new Map(seriesRows.map((row) => [row.id, row.title])),
    seriesSkipRows: await readScoped(tx, "tripSeriesSkips", scope),
    seriesCrewRows: await readScoped(tx, "tripSeriesCrew", scope),
  };
}

/** Reviews with their live reply folded onto the row (one per review). */
async function readReviewRowsWithReplies(tx: AppTransaction, shopId: string) {
  return tx
    .select({
      review: tripReviews,
      diverName: peopleWithRemoved.fullName,
      replyBody: reviewReplies.body,
    })
    .from(tripReviews)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, tripReviews.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .leftJoin(
      reviewReplies,
      and(
        eq(reviewReplies.reviewId, tripReviews.id),
        eq(reviewReplies.shopId, shopId),
        isNull(reviewReplies.deletedAt),
      ),
    )
    .where(eq(tripReviews.shopId, shopId))
    .orderBy(asc(tripReviews.createdAt), asc(tripReviews.id));
}

/** Every crew assignment of the shop's departures (trip_assignments.csv). */
async function readTripAssignmentRows(tx: AppTransaction, shopId: string) {
  return tx
    .select(getTableColumns(tripAssignments))
    .from(tripAssignments)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tripAssignments.tripId))
    .where(eq(tripsWithDeleted.shopId, shopId))
    .orderBy(asc(tripAssignments.tripId), asc(tripAssignments.personId));
}

/** Live away days and every "working it anyway", live or taken back (records review S2). */
async function readCrewAwayRows(tx: AppTransaction, scope: ShopExportScope) {
  const { shopId } = scope;
  return {
    crewAwayRows: await tx
      .select()
      .from(crewAvailabilityBlocks)
      .where(
        and(eq(crewAvailabilityBlocks.shopId, shopId), isNull(crewAvailabilityBlocks.deletedAt)),
      )
      .orderBy(asc(crewAvailabilityBlocks.startsOn), asc(crewAvailabilityBlocks.id)),
    crewAwayAcknowledgementRows: await readScoped(tx, "crewAwayAcknowledgements", scope),
  };
}

/** The drill log: the safety records a shop keeps beside its roll call (loop 5). */
async function readSafetyRecords(tx: AppTransaction, scope: ShopExportScope) {
  return {
    safetyDrillRows: await readScoped(tx, "safetyDrills", scope),
    safetyDrillParticipantRows: await readScoped(tx, "safetyDrillParticipants", scope),
    ...(await readShopInbox(tx, scope)),
  };
}

/** The inbox, the shop's answers, the notes to a departure and the found-items shelf (ADR 20260907-two-way-inbox). */
async function readShopInbox(tx: AppTransaction, scope: ShopExportScope) {
  return {
    inboundMessageRows: await readScoped(tx, "inboundMessages", scope),
    staffReplyRows: await readScoped(tx, "staffReplies", scope),
    interestReplyRows: await readScoped(tx, "interestReplies", scope),
    departureNoteRows: await readScoped(tx, "departureNotes", scope),
    lostItemRows: await readScoped(tx, "lostItems", scope),
  };
}

function readTripRecapPhotoRows(tx: AppTransaction, shopId: string) {
  return tx
    .select({
      photo: tripRecapPhotos,
      tripTitle: tripsWithDeleted.title,
      uploadedByName: peopleWithRemoved.fullName,
    })
    .from(tripRecapPhotos)
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, tripRecapPhotos.tripId), eq(tripsWithDeleted.shopId, shopId)),
    )
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, tripRecapPhotos.uploadedByPersonId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .where(eq(tripRecapPhotos.shopId, shopId))
    .orderBy(asc(tripRecapPhotos.createdAt), asc(tripRecapPhotos.id));
}

// length-ok: over the limit when the rule was set
/** Everybody on file, by name, with the roles each holds. */
async function readPeopleAndRoles(tx: AppTransaction, scope: ShopExportScope) {
  const { shopId } = scope;
  const peopleRows = await readScoped(tx, "people", scope);
  const personName = new Map(peopleRows.map((row) => [row.id, row.fullName]));

  // Joined through people rather than an id list: a long-lived shop's
  // lifetime roster would otherwise blow PostgreSQL's bind-parameter limit.
  const roleRows = await tx
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, personRoles.personId))
    .where(eq(peopleWithRemoved.shopId, shopId));
  const rolesByPerson = new Map<string, string[]>();
  for (const row of roleRows) {
    const roles = rolesByPerson.get(row.personId) ?? [];
    roles.push(row.role);
    rolesByPerson.set(row.personId, roles);
  }
  const personRolesText = (personId: string) =>
    (rolesByPerson.get(personId) ?? []).sort().join("; ");
  return {
    peopleRows,
    personName,
    personRolesText,
  };
}

/** Dive sites and the creatures listed at each. */
async function readSiteRows(tx: AppTransaction, scope: ShopExportScope) {
  const siteRows = await readScoped(tx, "diveSites", scope);
  const siteName = new Map(siteRows.map((row) => [row.id, row.name]));

  const creatureRows = await readScoped(tx, "diveSiteCreatures", scope);
  return {
    siteRows,
    siteName,
    creatureRows,
  };
}

/** Recap photos, reviews with their moderation, and the private feedback. */
async function readAfterTheDiveRows(tx: AppTransaction, scope: ShopExportScope) {
  const { shopId } = scope;
  const recapPhotoRows = await readScoped(tx, "recapPhotos", scope);

  const tripRecapPhotoRows = await readTripRecapPhotoRows(tx, shopId);

  const reviewModerationRows = await tx
    .select({ event: reviewModerationEvents, staffName: peopleWithRemoved.fullName })
    .from(reviewModerationEvents)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, reviewModerationEvents.recordedByPersonId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .where(eq(reviewModerationEvents.shopId, shopId))
    .orderBy(asc(reviewModerationEvents.occurredAt), asc(reviewModerationEvents.id));

  const reviewRows = await readReviewRowsWithReplies(tx, shopId);

  // The diver's private recap feedback (ADR 20260904-reef-all-the-way-down, D40), the shop's own record.
  const recapPulseRows = await tx
    .select({ pulse: recapPulses, diverName: peopleWithRemoved.fullName })
    .from(recapPulses)
    // Tenant stated in the join rather than trusted from `createBookingRecord` three files away.
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, recapPulses.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(eq(recapPulses.shopId, shopId))
    .orderBy(asc(recapPulses.createdAt), asc(recapPulses.id));
  return {
    recapPhotoRows,
    tripRecapPhotoRows,
    reviewModerationRows,
    reviewRows,
    recapPulseRows,
  };
}

/** What the shop sells and what was bought: deals, packages, courses, orders and bench bills. */
async function readCatalogAndOrderRows(tx: AppTransaction, scope: ShopExportScope) {
  const { promoCodeRows, lastMinutePromoRows } = await readDealRows(tx, scope);
  const promoCodeText = new Map(promoCodeRows.map((row) => [row.id, row.code]));

  const divePackageRows = await readScoped(tx, "divePackages", scope);
  const entitlementRows = await readScoped(tx, "divePackageEntitlements", scope);

  const courseRows = await readScoped(tx, "courses", scope);
  const courseTitle = new Map(courseRows.map((row) => [row.id, row.title]));

  const orderRows = await readScoped(tx, "orders", scope);

  const orderLineRows = await readScoped(tx, "orderLineItems", scope);

  const workOrderBillRows = await readScoped(tx, "workOrderBills", scope);

  const customerGearReminderSettingRows = await readScoped(
    tx,
    "customerGearReminderSettings",
    scope,
  );
  return {
    promoCodeRows,
    promoCodeText,
    tripDealIds: new Set(lastMinutePromoRows.map((row) => row.id)),
    lastMinutePromoRows,
    divePackageRows,
    entitlementRows,
    courseRows,
    courseTitle,
    orderRows,
    orderLineRows,
    workOrderBillRows,
    customerGearReminderSettingRows,
  };
}

/** Every departure, deleted ones too, with its days, dives and requirements. */
async function readTripRows(tx: AppTransaction, scope: ShopExportScope) {
  const { shopId } = scope;
  const tripRows = await tx
    .select()
    .from(includingDeleted(tripsWithDeleted))
    .where(eq(tripsWithDeleted.shopId, shopId))
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.id));
  const tripTitle = new Map(tripRows.map((row) => [row.id, row.title]));
  const tripStartsAt = new Map(tripRows.map((row) => [row.id, row.startsAt]));

  const scheduleDayRows = await tx
    .select()
    .from(tripScheduleDays)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tripScheduleDays.tripId))
    .where(eq(tripsWithDeleted.shopId, shopId))
    .orderBy(asc(tripScheduleDays.tripId), asc(tripScheduleDays.dayNumber));

  const tripDiveRows = await tx
    .select(getTableColumns(tripDives))
    .from(tripDives)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, tripDives.tripId))
    .where(eq(tripsWithDeleted.shopId, shopId))
    .orderBy(asc(tripDives.tripId), asc(tripDives.diveNumber));

  const requirementRows = await readScoped(tx, "tripRequirements", scope);
  const requirementsByTrip = new Map(requirementRows.map((row) => [row.tripId, row]));
  const orderedRequirementRows = tripRows
    .filter((trip) => requirementsByTrip.has(trip.id))
    .map((trip) => requirementsByTrip.get(trip.id));
  return {
    tripRows,
    tripTitle,
    tripStartsAt,
    scheduleDayRows,
    tripDiveRows,
    orderedRequirementRows,
  };
}

/** Who crews what: assignments, shifts, days away and asks for a boat. */
async function readCrewRows(tx: AppTransaction, scope: ShopExportScope) {
  const { shopId } = scope;
  const assignmentRows = await readTripAssignmentRows(tx, shopId);

  const staffShiftRows = await tx
    .select()
    .from(staffShifts)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, staffShifts.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(eq(staffShifts.shopId, shopId))
    .orderBy(asc(staffShifts.startsAt), asc(staffShifts.id));

  // The crew's own two tables, and every "working it anyway".
  const { crewAwayRows, crewAwayAcknowledgementRows } = await readCrewAwayRows(tx, scope);

  const crewRequestRows = await tx
    .select()
    .from(crewAssignmentRequests)
    .where(and(eq(crewAssignmentRequests.shopId, shopId), isNull(crewAssignmentRequests.deletedAt)))
    .orderBy(asc(crewAssignmentRequests.requestedAt), asc(crewAssignmentRequests.id));
  return {
    assignmentRows,
    staffShiftRows,
    crewAwayRows,
    crewAwayAcknowledgementRows,
    crewRequestRows,
  };
}

/** Every seat, with who referred it, its payment entries and its checkouts. */
async function readBookingRows(tx: AppTransaction, scope: ShopExportScope) {
  const { shopId } = scope;
  // `bookings.csv` is diffed, so: seat time, then diver name (`created_at` ties under one clock), never random id.
  // `leftJoin` people: a migration must not drop a booking over a missing parent; null names sort last.
  const bookingRows = await tx
    .select(getTableColumns(bookings))
    .from(bookings)
    .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(eq(bookings.shopId, shopId))
    .orderBy(asc(bookings.createdAt), asc(peopleWithRemoved.fullName), asc(bookings.id));
  const bookingPerson = new Map(bookingRows.map((row) => [row.id, row.personId]));

  const tripHelpRequestRows = await readScoped(tx, "tripHelpRequests", scope);

  const tipRows = await readTipRows(tx, scope);

  // A booking's payment state is its newest entry. The entries
  // come oldest first, so the map keeps the last one per booking.
  const paymentEventRows = await readScoped(tx, "bookingPaymentEvents", scope);
  const paymentByBooking = new Map(paymentEventRows.map((row) => [row.bookingId, row]));

  // The diver's link that brought a seat, folded into bookings.csv beside
  // `party_lead_booking_id`.
  const buddyReferralByBooking = new Map(
    (await tx.select().from(bookingReferrals).where(eq(bookingReferrals.shopId, shopId))).map(
      (row) => [row.bookingId, row.referredByBookingId],
    ),
  );

  const checkoutRows = await readScoped(tx, "checkoutsOfEitherPurpose", scope);
  const checkoutBookingRows = await readScoped(tx, "checkoutBookingsOfEitherPurpose", scope);
  return {
    bookingRows,
    bookingPerson,
    tripHelpRequestRows,
    tipRows,
    paymentByBooking,
    buddyReferralByBooking,
    paymentEventRows,
    checkoutRows,
    checkoutBookingRows,
  };
}

/** Notes, activity, notices, arrivals, roll call and buddy teams. */
async function readDeskAndDeckRows(
  tx: AppTransaction,
  scope: ShopExportScope,
  personName: ReadonlyMap<string, string>,
  bookingPerson: ReadonlyMap<string, string>,
) {
  const noteRows = await readScoped(tx, "internalNotes", scope);

  const activityRows = await readScoped(tx, "activityEvents", scope);

  const whatsAppUsageRows = await readScoped(tx, "whatsAppDeliveredUsage", scope);
  const notificationRows = await readScoped(tx, "notificationDeliveries", scope);

  const arrivalRows = await readScoped(tx, "bookingArrivalEvents", scope);

  const rollCallMarks = splitRollCallRows(
    await readScoped(tx, "rollCallEventsBothSubjects", scope),
  );

  // `buddy_teams.csv` in the panel's order (H-20260916-tiebreaker-user-visible-list).
  const buddyPairRows = sortBuddyMemberRowsByTeam(
    await readScoped(tx, "buddyTeamMembers", scope),
    (row) => {
      const memberId = row.bookingId ? bookingPerson.get(row.bookingId) : row.crewPersonId;
      return (memberId ? personName.get(memberId) : undefined) ?? "";
    },
  );
  return {
    noteRows,
    activityRows,
    notificationRows,
    whatsAppUsageRows,
    arrivalRows,
    rollCallRows: rollCallMarks.seats,
    crewRollCallRows: rollCallMarks.crew,
    buddyPairRows,
  };
}

/** Releases, their templates and seals, and the course forms. */
async function readWaiverAndFormRows(tx: AppTransaction, scope: ShopExportScope) {
  const templateRows = await readScoped(tx, "waiverTemplates", scope);

  const waiverMaterialityRows = await readScoped(tx, "waiverMaterialityDecisions", scope);

  const waiverRows = await readScoped(tx, "waiverRecords", scope);

  const courseFormRows = await readScoped(tx, "courseForms", scope);
  const courseFormVersionRows = await readScoped(tx, "courseFormVersions", scope);
  const courseFormRequirementRows = await readScoped(tx, "courseFormRequirements", scope);
  const courseFormRecordRows = await readScoped(tx, "courseFormRecords", scope);
  return {
    templateRows,
    waiverMaterialityRows,
    waiverRows,
    waiverSealAcknowledgementRows: await readScoped(tx, "waiverSealAcknowledgements", scope),
    courseFormRows,
    courseFormVersionRows,
    courseFormRequirementRows,
    courseFormRecordRows,
  };
}

/** Rental fit, the rack, and the bench. */
async function readGearRows(tx: AppTransaction, scope: ShopExportScope) {
  const rentalFitRows = await readScoped(tx, "rentalFitProfiles", scope);

  const gearItemRows = await readScoped(tx, "gearItems", scope);
  const gearItemLabel = new Map(gearItemRows.map((row) => [row.id, row.label]));

  const gearServiceEventRows = await readScoped(tx, "gearServiceEvents", scope);

  const gearReservationRows = await readScoped(tx, "gearReservations", scope);

  // The bench (ADR 20261008-gear-work-orders): a diver's own pieces, the
  // tickets about them, and what each ticket cost.
  const customerGearItemRows = await readScoped(tx, "customerGearItems", scope);

  const workOrderRows = await readScoped(tx, "workOrders", scope);

  const workOrderItemRows = await readScoped(tx, "workOrderItems", scope);

  const workOrderLineRows = await readScoped(tx, "workOrderLines", scope);

  const workOrderCareRows = await readScoped(tx, "workOrderCare", scope);

  const workOrderEventRows = await readScoped(tx, "workOrderEvents", scope);
  return {
    rentalFitRows,
    gearItemRows,
    gearItemLabel,
    gearServiceEventRows,
    gearReservationRows,
    customerGearItemRows,
    workOrderRows,
    workOrderItemRows,
    workOrderLineRows,
    workOrderCareRows,
    workOrderEventRows,
  };
}

type Cards = Awaited<ReturnType<typeof loadCardExportRows>>;
type WaiverRows = Awaited<ReturnType<typeof readWaiverAndFormRows>>["waiverRows"];

/** Per-person rollups for contacts.csv. Archived cards never represent a
 * diver in a migration file; archived people still export, marked. */
function rollUpByPerson(cardExport: Cards, waiverRows: WaiverRows) {
  const cardsByPerson = new Map<string, typeof cardExport.certifications>();
  for (const card of cardExport.certifications) {
    if (card.deletedAt) continue;
    cardsByPerson.set(card.personId, [...(cardsByPerson.get(card.personId) ?? []), card]);
  }
  const nitroxVerified = new Set(
    cardExport.nitroxCertifications
      .filter((card) => card.status === "verified" && !card.deletedAt)
      .map((card) => card.personId),
  );
  /**
   * People a held card refutes, as `listCertificationSummaries` tests, restated because its `inArray` would exceed
   * Postgres's bind-parameter limit on a long roster. An unsighted self-declaration is not a card.
   */
  const cardedPeople = new Set<string>();
  for (const card of cardExport.cardRows) {
    if (!card.deletedAt && !isUnsightedSelfDeclaration(card)) cardedPeople.add(card.personId);
  }

  const waiversByPerson = new Map<string, typeof waiverRows>();
  for (const record of waiverRows) {
    waiversByPerson.set(record.personId, [...(waiversByPerson.get(record.personId) ?? []), record]);
  }
  return { cardsByPerson, nitroxVerified, cardedPeople, waiversByPerson };
}

/**
 * Everything the shop bundle's files are built from, read once in its transaction; null for an unknown shop.
 * The caller words the field guide's cards, because the file is what chooses the language.
 */
export async function loadShopExportContext(
  tx: AppTransaction,
  shopId: string,
  cardsIn: typeof fieldGuideCardsIn,
) {
  const [shop] = await tx.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!shop) return null;
  const scope: ShopExportScope = { kind: "shop", shopId };

  const people = await readPeopleAndRoles(tx, scope);
  const sites = await readSiteRows(tx, scope);
  const afterTheDive = await readAfterTheDiveRows(tx, scope);
  const catalog = await readCatalogAndOrderRows(tx, scope);
  const trips = await readTripRows(tx, scope);
  const seats = await readBookingRows(tx, scope);
  const cardExport = await loadCardExportRows(tx, scope);
  const papers = await readWaiverAndFormRows(tx, scope);
  const gear = await readGearRows(tx, scope);
  const importedPaymentHistoryRows = await readScoped(tx, "importedPaymentHistory", scope);

  const boatRows = await readScoped(tx, "boats", scope);

  const boatName = new Map(boatRows.map((row) => [row.id, row.name]));

  // Stored image and document URLs referenced by the export's CSVs.
  const photoUrls = [
    ...profileAndRecapPhotoUrls(people.peopleRows, afterTheDive.recapPhotoRows),
    ...afterTheDive.tripRecapPhotoRows.map(({ photo }) => photo.imageUrl),
    ...trips.tripRows.map((row) => row.arrivalPhotoUrl).concat(boatRows.map((row) => row.photoUrl)),
    ...sites.siteRows.flatMap((row) => [
      row.satelliteImageUrl,
      row.routeImageUrl,
      ...row.imageUrls,
    ]),
    // No field-guide photos: they are DiveDay's assets (ADR 20260813-marine-life-is-diveday-copy).
    ...catalog.courseRows.flatMap((row) => [
      row.heroImageUrl,
      ...row.galleryPhotos.map((photo) => photo.url),
    ]),
    ...papers.waiverRows.flatMap((row) => [
      row.importSourceDocumentUrl,
      row.importSourceMedicalDocumentUrl,
    ]),
    ...importedPaymentHistoryRows.map((row) => row.receiptDocumentUrl),
  ].filter((url): url is string => Boolean(url));

  return {
    shop,
    ...people,
    ...sites,
    cardById: new Map(
      cardsIn(sites.creatureRows, shop.defaultLocale).map((card) => [card.id, card]),
    ),
    ...afterTheDive,
    ...catalog,
    ...(await readSeriesRecordRows(tx, scope)),
    ...(await readInterestExportRows(tx, scope)),
    ...trips,
    ...(await readDepartureAuditExportContext(tx, scope)),
    ...(await readSafetyRecords(tx, scope)),
    ...(await readCrewRows(tx, scope)),
    ...(await readSafetyRecordRows(tx, scope)),
    ...seats,
    ...(await readDepartureRecords(tx, scope)),
    ...(await readDeskAndDeckRows(tx, scope, people.personName, seats.bookingPerson)),
    cardRows: cardExport.cardRows,
    certificationRows: cardExport.certifications,
    juniorReviewRows: cardExport.juniorReviewRows,
    ...papers,
    ...gear,
    ...(await readDepartureCheckRows(tx, scope)),
    ...(await readPersonalInstrumentHistory(tx, scope)),
    importedPaymentHistoryRows,
    boatRows,
    boatName,
    tripLensRows: await readScoped(tx, "tripLenses", scope),
    shopTextTranslationRows: await readScoped(tx, "shopTextTranslations", scope),
    fitByPerson: new Map(gear.rentalFitRows.map((row) => [row.personId, row])),
    ...rollUpByPerson(cardExport, papers.waiverRows),
    photoUrls,
  };
}

/** Shop-wide codes and last-minute deals, split by whether the deal names a trip (ADR 20261103-a-deal-is-one-row). */
async function readDealRows(tx: AppTransaction, scope: ShopExportScope) {
  const dealRows = await readScoped(tx, "deals", scope);
  return {
    promoCodeRows: dealRows.filter((row) => row.tripId === null),
    lastMinutePromoRows: dealRows.flatMap((row) =>
      row.tripId === null ? [] : [{ ...row, tripId: row.tripId }],
    ),
  };
}

async function readInterestExportRows(tx: AppTransaction, scope: ShopExportScope) {
  const interestRows = await readScoped(tx, "interests", scope);
  const dateRequestOfferBookingRows = await readScoped(tx, "dateRequestOfferBookings", scope);
  return { interestRows, dateRequestOfferBookingRows };
}

export type ShopExportContext = NonNullable<Awaited<ReturnType<typeof loadShopExportContext>>>;

/** Public introductions hold personal pictures even when their shop display is off. */
function profileAndRecapPhotoUrls(
  peopleRows: readonly {
    publicStaffProfile: { photoUrls: string[] } | null;
    diverPhotoPath: string | null;
  }[],
  recapPhotoRows: readonly { imageUrl: string }[],
) {
  return [
    ...peopleRows.flatMap((row) => (row.diverPhotoPath ? [row.diverPhotoPath] : [])),
    ...peopleRows.flatMap((row) => row.publicStaffProfile?.photoUrls ?? []),
    ...recapPhotoRows.map((row) => row.imageUrl),
  ];
}
