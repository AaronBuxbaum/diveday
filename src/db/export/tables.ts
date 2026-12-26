import { and, asc, count, eq, inArray, notInArray, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { auditMarkFirst } from "@/db/boarding/roll-call-order";
import type { DbExecutor } from "@/db/client";
import { tipAmountCents } from "@/db/money/tip-amounts";
import { unshownOrder } from "@/db/platform/query-helpers";
import {
  activityEvents,
  boatSnags,
  boats,
  bookingArrivalEvents,
  bookingPaymentEvents,
  buddyTeamMembers,
  cards,
  certificationJuniorReviews,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  computerDiveProfiles,
  computerDives,
  computerImportBatches,
  courseElearningCodes,
  courseFormRecords,
  courseFormRequirements,
  courseForms,
  courseFormVersions,
  courseSessionProgress,
  courses,
  crewAwayAcknowledgements,
  customerGearItems,
  customerGearReminderSettings,
  dateRequestOfferBookings,
  deals,
  departureBoatSafetySnapshots,
  departureNotes,
  disruptionRecoveryEvents,
  divePackageEntitlements,
  divePackages,
  diveParticipationNotes,
  diveSiteCreatures,
  diveSites,
  executedDives,
  gearItems,
  gearReservations,
  gearServiceEvents,
  importedPaymentHistory,
  inboundMessages,
  incidentAlertRecipients,
  incidentReportAddenda,
  incidentReportPeople,
  incidentReports,
  interestReplies,
  interests,
  internalNotes,
  lostItems,
  notificationDeliveries,
  orderLineItems,
  orders,
  peopleWithRemoved,
  preDepartureCheckEvents,
  preDepartureChecklistItems,
  priorGearAssignments,
  priorVisits,
  recapPhotos,
  recoveryActivities,
  recoveryActivityEvents,
  recoveryActivityOffers,
  recoveryActivityParticipants,
  rentalFitProfiles,
  rollCallDeckCounts,
  rollCallEventsBothSubjects,
  safetyDrillParticipants,
  safetyDrills,
  shopTextTranslations,
  staffCredentialHistory,
  staffCredentials,
  staffReplies,
  tipCheckouts,
  tripChangeEvents,
  tripConservation,
  tripCreditEntries,
  tripHelpRequests,
  tripLenses,
  tripRequirements,
  tripSeries,
  tripSeriesCrew,
  tripSeriesSkips,
  tripSightings,
  tripStageEvents,
  waiverMaterialityDecisions,
  waiverRecords,
  waiverSealAcknowledgements,
  waiverTemplates,
  whatsAppDeliveredUsage,
  workOrderBills,
  workOrderCare,
  workOrderEvents,
  workOrderItems,
  workOrderLines,
  workOrders,
} from "@/db/schema";
import { DESK_ONLY_CODES } from "@/lib/records/activity";
import type { CsvValue, ExportTable } from "@/lib/records/export";
import type { ExportScope } from "./scoped-read";

/**
 * **The tables the export bundles read whole**, one entry per table: which
 * table, the total order its rows are written in, and the columns that scope
 * a read to one shop — and, where the per-diver bundle reads the same table,
 * to one person or to that person's bookings.
 *
 * Both bundles in `./index.ts` read through this list with one reader,
 * {@link readScoped}: a shop scope takes every entry by `shopColumn` alone,
 * and a diver scope takes the entries it shares by `personColumn` or
 * `bookingColumn` *and* `shopColumn`. One list means the two bundles cannot
 * disagree about a table's row order, and a reader can see in one place which
 * tables a diver's own bundle draws on (`erasure-coverage.test.ts` holds that
 * set against the erasure path).
 *
 * Only the plain `select * from t where shop_id = $1 order by …` reads live
 * here. A read that joins, filters on anything else, or shapes its columns
 * stays written out in the loader, where the reason for its shape is next to
 * it — `trips` among them on purpose, since `scripts/check-live-trips.mjs`
 * can only see a read of `trips` that names the table at the query.
 */
export type ExportTableRead = {
  table: PgTable;
  everyRow: (db: DbExecutor) => unknown;
  /** The total order rows are written in. Empty only where the loader reorders. */
  order: SQL[];
  /**
   * Which of the table's rows are a shop record at all, when not every row
   * is: `activity_events` holds the crew's desk-only handoff lines beside the
   * trail.
   */
  records?: SQL;
  scope: {
    shopColumn: AnyPgColumn;
    /** The diver bundle reads this table by `personColumn = personId`. */
    personColumn?: AnyPgColumn;
    /** The diver bundle reads this table by `bookingColumn in (their bookings)`. */
    bookingColumn?: AnyPgColumn;
  };
};

function exported<Table extends PgTable>(table: Table) {
  return { table, everyRow: (db: DbExecutor) => db.select().from(table) };
}

export const EXPORT_TABLES = {
  people: {
    ...exported(peopleWithRemoved),
    order: [asc(peopleWithRemoved.createdAt), asc(peopleWithRemoved.id)],
    scope: { shopColumn: peopleWithRemoved.shopId },
  },
  diveSites: {
    ...exported(diveSites),
    order: [asc(diveSites.createdAt), asc(diveSites.id)],
    scope: { shopColumn: diveSites.shopId },
  },
  diveSiteCreatures: {
    ...exported(diveSiteCreatures),
    // The order the shop put its field guide in, then id — the same total
    // order `listDiveSiteCreatures` reads, so an export and a briefing can
    // never disagree about which face comes first.
    order: [
      asc(diveSiteCreatures.diveSiteId),
      asc(diveSiteCreatures.position),
      asc(diveSiteCreatures.id),
    ],
    scope: { shopColumn: diveSiteCreatures.shopId },
  },
  recapPhotos: {
    ...exported(recapPhotos),
    order: [asc(recapPhotos.createdAt), asc(recapPhotos.id)],
    scope: { shopColumn: recapPhotos.shopId, bookingColumn: recapPhotos.bookingId },
  },
  // Both kinds of deal: the shop bundle splits them into shop_promo_codes.csv
  // and trip_last_minute_promos.csv by `trip_id` (ADR 20261103-a-deal-is-one-row).
  deals: {
    ...exported(deals),
    order: [asc(deals.createdAt), asc(deals.id)],
    scope: { shopColumn: deals.shopId },
  },
  // The shop's own price list of prepaid packages, and every dive a diver
  // has bought and not yet taken (ADR
  // 20260822-a-package-is-entitlements-not-money). Both are shop records by
  // the export rule's own test — neither is a credential, an infrastructure
  // pointer, nor DiveDay's bookkeeping about its own machinery — and the
  // entitlements are the sharper of the two: they are money a diver has
  // already handed over, so a bundle without them describes a shop that
  // owes nobody anything.
  divePackages: {
    ...exported(divePackages),
    order: [asc(divePackages.createdAt), asc(divePackages.id)],
    scope: { shopColumn: divePackages.shopId },
  },
  divePackageEntitlements: {
    ...exported(divePackageEntitlements),
    order: [asc(divePackageEntitlements.createdAt), asc(divePackageEntitlements.id)],
    scope: {
      shopColumn: divePackageEntitlements.shopId,
      personColumn: divePackageEntitlements.personId,
    },
  },
  courses: {
    ...exported(courses),
    order: [asc(courses.createdAt), asc(courses.id)],
    scope: { shopColumn: courses.shopId },
  },
  tripSeries: {
    ...exported(tripSeries),
    order: [asc(tripSeries.createdAt), asc(tripSeries.id)],
    scope: { shopColumn: tripSeries.shopId },
  },
  tripSeriesCrew: {
    ...exported(tripSeriesCrew),
    order: [asc(tripSeriesCrew.seriesId), asc(tripSeriesCrew.personId)],
    scope: { shopColumn: tripSeriesCrew.shopId },
  },
  tripSeriesSkips: {
    ...exported(tripSeriesSkips),
    order: [asc(tripSeriesSkips.createdAt), asc(tripSeriesSkips.id)],
    scope: { shopColumn: tripSeriesSkips.shopId },
  },
  // Everyone who wanted a seat, every scope in one file (ADR
  // 20261017-one-interest-with-a-scope). A date interest may carry no person: it is in
  // the shop's bundle and in no diver's, which is the person-scope rule.
  interests: {
    ...exported(interests),
    order: [asc(interests.askedAt), asc(interests.id)],
    scope: { shopColumn: interests.shopId, personColumn: interests.personId },
  },
  dateRequestOfferBookings: {
    ...exported(dateRequestOfferBookings),
    order: [asc(dateRequestOfferBookings.interestId), asc(dateRequestOfferBookings.bookingId)],
    scope: { shopColumn: dateRequestOfferBookings.shopId },
  },
  orders: {
    ...exported(orders),
    order: [asc(orders.createdAt), asc(orders.id)],
    scope: { shopColumn: orders.shopId, personColumn: orders.personId },
  },
  orderLineItems: {
    ...exported(orderLineItems),
    order: [asc(orderLineItems.orderId), asc(orderLineItems.createdAt), asc(orderLineItems.id)],
    scope: { shopColumn: orderLineItems.shopId },
  },
  // Which order billed which service ticket, and a customer piece's reminder
  // switch (ADR 20261008-work-order-follow-up). Shop-scoped only: neither
  // names a person, and both are read beside the ticket and the piece.
  workOrderBills: {
    ...exported(workOrderBills),
    order: [asc(workOrderBills.createdAt), asc(workOrderBills.id)],
    scope: { shopColumn: workOrderBills.shopId },
  },
  customerGearReminderSettings: {
    ...exported(customerGearReminderSettings),
    order: [asc(customerGearReminderSettings.createdAt), asc(customerGearReminderSettings.id)],
    scope: { shopColumn: customerGearReminderSettings.shopId },
  },
  recoveryActivities: {
    ...exported(recoveryActivities),
    order: [asc(recoveryActivities.createdAt), asc(recoveryActivities.id)],
    scope: { shopColumn: recoveryActivities.shopId },
  },
  recoveryActivityOffers: {
    ...exported(recoveryActivityOffers),
    order: [asc(recoveryActivityOffers.preparedAt), asc(recoveryActivityOffers.id)],
    scope: { shopColumn: recoveryActivityOffers.shopId },
  },
  recoveryActivityParticipants: {
    ...exported(recoveryActivityParticipants),
    order: [asc(recoveryActivityParticipants.confirmedAt), asc(recoveryActivityParticipants.id)],
    scope: {
      shopColumn: recoveryActivityParticipants.shopId,
      personColumn: recoveryActivityParticipants.personId,
    },
  },
  recoveryActivityEvents: {
    ...exported(recoveryActivityEvents),
    order: [asc(recoveryActivityEvents.recordedAt), asc(recoveryActivityEvents.id)],
    scope: { shopColumn: recoveryActivityEvents.shopId },
  },
  disruptionRecoveryEvents: {
    ...exported(disruptionRecoveryEvents),
    order: [asc(disruptionRecoveryEvents.seq), asc(disruptionRecoveryEvents.id)],
    scope: { shopColumn: disruptionRecoveryEvents.shopId },
  },
  tripChangeEvents: {
    ...exported(tripChangeEvents),
    order: [asc(tripChangeEvents.occurredAt), asc(tripChangeEvents.seq), asc(tripChangeEvents.id)],
    scope: { shopColumn: tripChangeEvents.shopId },
  },
  safetyDrills: {
    ...exported(safetyDrills),
    order: [asc(safetyDrills.heldOn), asc(safetyDrills.id)],
    scope: { shopColumn: safetyDrills.shopId },
  },
  safetyDrillParticipants: {
    ...exported(safetyDrillParticipants),
    order: [asc(safetyDrillParticipants.drillId), asc(safetyDrillParticipants.id)],
    scope: { shopColumn: safetyDrillParticipants.shopId },
  },
  tripStageEvents: {
    ...exported(tripStageEvents),
    order: [asc(tripStageEvents.recordedAt), asc(tripStageEvents.seq), asc(tripStageEvents.id)],
    scope: { shopColumn: tripStageEvents.shopId },
  },
  tripRequirements: {
    ...exported(tripRequirements),
    order: [],
    scope: { shopColumn: tripRequirements.shopId },
  },
  // Incident reports (ADR 20261012-incident-reports). Shop bundle only: the
  // diver's own bundle leaves them out by decision (H-20261013-incident-report-erasure).
  incidentReports: {
    ...exported(incidentReports),
    order: [asc(incidentReports.createdAt), asc(incidentReports.id)],
    scope: { shopColumn: incidentReports.shopId },
  },
  incidentAlertRecipients: {
    ...exported(incidentAlertRecipients),
    order: [asc(incidentAlertRecipients.reportId), asc(incidentAlertRecipients.personId)],
    scope: { shopColumn: incidentAlertRecipients.shopId },
  },
  incidentReportPeople: {
    ...exported(incidentReportPeople),
    order: [asc(incidentReportPeople.createdAt), asc(incidentReportPeople.id)],
    scope: { shopColumn: incidentReportPeople.shopId },
  },
  incidentReportAddenda: {
    ...exported(incidentReportAddenda),
    order: [asc(incidentReportAddenda.createdAt), asc(incidentReportAddenda.id)],
    scope: { shopColumn: incidentReportAddenda.shopId },
  },
  staffCredentialHistory: {
    ...exported(staffCredentialHistory),
    order: [asc(staffCredentialHistory.seq)],
    scope: { shopColumn: staffCredentialHistory.shopId },
  },
  staffCredentials: {
    ...exported(staffCredentials),
    order: [asc(staffCredentials.createdAt), asc(staffCredentials.id)],
    scope: { shopColumn: staffCredentials.shopId, personColumn: staffCredentials.personId },
  },
  tripHelpRequests: {
    ...exported(tripHelpRequests),
    order: [asc(tripHelpRequests.createdAt), asc(tripHelpRequests.id)],
    scope: { shopColumn: tripHelpRequests.shopId },
  },
  // A booking's money, as its entries. The newest entry per
  // booking also folds into bookings.csv as its payment_* columns — the
  // state as it stands. Oldest first in write order, so a reader replaying
  // the file in order arrives at that folded state.
  tripCreditEntries: {
    ...exported(tripCreditEntries),
    order: [asc(tripCreditEntries.occurredAt), asc(tripCreditEntries.seq)],
    scope: { shopColumn: tripCreditEntries.shopId, personColumn: tripCreditEntries.personId },
  },
  bookingPaymentEvents: {
    ...exported(bookingPaymentEvents),
    order: [asc(bookingPaymentEvents.occurredAt), asc(bookingPaymentEvents.seq)],
    scope: {
      shopColumn: bookingPaymentEvents.shopId,
      bookingColumn: bookingPaymentEvents.bookingId,
    },
  },
  // What the shop *asked* for, next to what it was paid. `booking_payments`
  // folds into bookings.csv and `booking_payment_events` says how that
  // state moved; neither can show an attempt that was never finished, and
  // an abandoned checkout is a real fact about a diver who reached the
  // payment page. Oldest first, like the other append-shaped files.
  checkoutsOfEitherPurpose: {
    ...exported(checkoutsOfEitherPurpose),
    order: [asc(checkoutsOfEitherPurpose.createdAt), asc(checkoutsOfEitherPurpose.id)],
    scope: { shopColumn: checkoutsOfEitherPurpose.shopId },
  },
  executedDives: {
    ...exported(executedDives),
    order: [asc(executedDives.tripId), asc(executedDives.diveNumber)],
    scope: { shopColumn: executedDives.shopId },
  },
  // The crew's own tally beside the dive log it sits under. Ordered by
  // departure then site then species, so a reader walking the file stays
  // inside one day and one reef.
  tripConservation: {
    ...exported(tripConservation),
    order: [asc(tripConservation.recordedAt), asc(tripConservation.id)],
    scope: { shopColumn: tripConservation.shopId },
  },
  tripSightings: {
    ...exported(tripSightings),
    order: [
      asc(tripSightings.tripId),
      asc(tripSightings.diveSiteName),
      asc(tripSightings.speciesSlug),
    ],
    scope: { shopColumn: tripSightings.shopId },
  },
  // Which seats each of those attempts was paying for. Ordered by checkout
  // then booking so a reader walking the file stays inside one attempt.
  checkoutBookingsOfEitherPurpose: {
    ...exported(checkoutBookingsOfEitherPurpose),
    order: [
      asc(checkoutBookingsOfEitherPurpose.checkoutId),
      asc(checkoutBookingsOfEitherPurpose.bookingId),
    ],
    scope: {
      shopColumn: checkoutBookingsOfEitherPurpose.shopId,
      bookingColumn: checkoutBookingsOfEitherPurpose.bookingId,
    },
  },
  internalNotes: {
    ...exported(internalNotes),
    order: [asc(internalNotes.createdAt), asc(internalNotes.id)],
    scope: { shopColumn: internalNotes.shopId },
  },
  // `seq` is the tiebreaker, not `id`: it is the column the in-product feed
  // already orders by within a single timestamp, so the exported file reads
  // in the order the shop saw the events happen.
  activityEvents: {
    ...exported(activityEvents),
    order: [asc(activityEvents.occurredAt), asc(activityEvents.seq)],
    scope: { shopColumn: activityEvents.shopId },
    records: notInArray(activityEvents.code, [...DESK_ONLY_CODES]),
  },
  // One row per (booking, kind) by unique index — a resend overwrites in
  // place — so this is the standing outcome per message, not a send log.
  whatsAppDeliveredUsage: {
    ...exported(whatsAppDeliveredUsage),
    order: [asc(whatsAppDeliveredUsage.deliveredAt), asc(whatsAppDeliveredUsage.id)],
    scope: { shopColumn: whatsAppDeliveredUsage.shopId },
  },
  notificationDeliveries: {
    ...exported(notificationDeliveries),
    order: [asc(notificationDeliveries.attemptedAt), asc(notificationDeliveries.id)],
    scope: {
      shopColumn: notificationDeliveries.shopId,
      bookingColumn: notificationDeliveries.bookingId,
    },
  },
  // The counter's own trail, oldest first for the same reason roll call's
  // is: it is replayed, and `occurred_at` ties under a batched offline
  // sync.
  bookingArrivalEvents: {
    ...exported(bookingArrivalEvents),
    order: [asc(bookingArrivalEvents.occurredAt), asc(bookingArrivalEvents.seq)],
    scope: {
      shopColumn: bookingArrivalEvents.shopId,
      bookingColumn: bookingArrivalEvents.bookingId,
    },
  },
  rollCallEventsBothSubjects: {
    ...exported(rollCallEventsBothSubjects),
    // `seq`, not `id`: the id is a random uuid, so two events sharing an
    // `occurred_at` came out in a different order every export — of the one
    // file a shop is meant to be able to diff against last week's.
    order: [...auditMarkFirst(rollCallEventsBothSubjects)],
    // Both halves, seat and crew: the shop bundle splits them into
    // roll_call_events.csv and roll_call_crew_events.csv by `subject_kind`
    // (`splitRollCallRows`), and a diver's scope by booking reads seats only.
    scope: {
      shopColumn: rollCallEventsBothSubjects.shopId,
      bookingColumn: rollCallEventsBothSubjects.bookingId,
    },
  },
  // Buddy teams standing at export time — not a history: dissolving a team
  // deletes the rows, and the trail that outlives them (`buddy_team_events`)
  // is an in-product operational record, deliberately not exported
  // (ADR 20260804-buddy-teams).
  buddyTeamMembers: {
    ...exported(buddyTeamMembers),
    // Ordered after the read, by team (`sortBuddyMemberRowsByTeam`): a team's
    // order needs its members' names, which this plain read
    // does not have.
    order: [],
    scope: { shopColumn: buddyTeamMembers.shopId },
  },
  // Every kind of card, in one file: `kind` says which, and
  // `level`/`specialty` carry the rung or the specialty.
  cards: {
    ...exported(cards),
    order: [asc(cards.createdAt), asc(cards.id)],
    scope: { shopColumn: cards.shopId, personColumn: cards.personId },
  },
  certificationJuniorReviews: {
    ...exported(certificationJuniorReviews),
    order: [asc(certificationJuniorReviews.recordedAt), asc(certificationJuniorReviews.id)],
    scope: {
      shopColumn: certificationJuniorReviews.shopId,
      personColumn: certificationJuniorReviews.personId,
    },
  },
  waiverTemplates: {
    ...exported(waiverTemplates),
    order: [asc(waiverTemplates.title), asc(waiverTemplates.version)],
    scope: { shopColumn: waiverTemplates.shopId },
  },
  waiverMaterialityDecisions: {
    ...exported(waiverMaterialityDecisions),
    order: [asc(waiverMaterialityDecisions.seq)],
    scope: { shopColumn: waiverMaterialityDecisions.shopId },
  },
  waiverSealAcknowledgements: {
    ...exported(waiverSealAcknowledgements),
    order: [asc(waiverSealAcknowledgements.acknowledgedAt), asc(waiverSealAcknowledgements.id)],
    scope: { shopColumn: waiverSealAcknowledgements.shopId },
  },
  waiverRecords: {
    table: waiverRecords,
    everyRow: (db: DbExecutor) => db.select().from(waiverRecords),
    order: [asc(waiverRecords.createdAt), asc(waiverRecords.id)],
    scope: { shopColumn: waiverRecords.shopId, personColumn: waiverRecords.personId },
  },
  // Course forms (ADR 20261008-course-forms): the shop's forms, every version
  // of their words, which course asks for which, and each signed record.
  courseForms: {
    ...exported(courseForms),
    order: [asc(courseForms.createdAt), asc(courseForms.id)],
    scope: { shopColumn: courseForms.shopId },
  },
  courseFormVersions: {
    ...exported(courseFormVersions),
    order: [asc(courseFormVersions.formId), asc(courseFormVersions.version)],
    scope: { shopColumn: courseFormVersions.shopId },
  },
  courseFormRequirements: {
    ...exported(courseFormRequirements),
    order: [
      asc(courseFormRequirements.courseId),
      asc(courseFormRequirements.position),
      asc(courseFormRequirements.id),
    ],
    scope: { shopColumn: courseFormRequirements.shopId },
  },
  courseFormRecords: {
    ...exported(courseFormRecords),
    order: [asc(courseFormRecords.createdAt), asc(courseFormRecords.id)],
    scope: { shopColumn: courseFormRecords.shopId, personColumn: courseFormRecords.personId },
  },
  rentalFitProfiles: {
    ...exported(rentalFitProfiles),
    order: [asc(rentalFitProfiles.createdAt), asc(rentalFitProfiles.id)],
    scope: { shopColumn: rentalFitProfiles.shopId, personColumn: rentalFitProfiles.personId },
  },
  gearItems: {
    ...exported(gearItems),
    order: [asc(gearItems.kind), asc(gearItems.label)],
    scope: { shopColumn: gearItems.shopId },
  },
  gearServiceEvents: {
    ...exported(gearServiceEvents),
    // The id tiebreaker keeps the bundle diffable when a batch write
    // lands several events on one timestamp (see rollCallEventsBothSubjects above).
    order: [
      asc(gearServiceEvents.servicedOn),
      asc(gearServiceEvents.createdAt),
      asc(gearServiceEvents.id),
    ],
    scope: { shopColumn: gearServiceEvents.shopId },
  },
  gearReservations: {
    ...exported(gearReservations),
    order: [
      asc(gearReservations.reservedFrom),
      asc(gearReservations.createdAt),
      asc(gearReservations.id),
    ],
    scope: { shopColumn: gearReservations.shopId },
  },
  // The bench (ADR 20261008-gear-work-orders). A diver's own pieces and the
  // tickets about them are theirs as well as the shop's, so both carry a
  // `personColumn` and travel in a diver's own bundle; the lines, the
  // piece-to-ticket joins and the status trail are read with their ticket.
  customerGearItems: {
    ...exported(customerGearItems),
    order: [asc(customerGearItems.createdAt), asc(customerGearItems.id)],
    scope: { shopColumn: customerGearItems.shopId, personColumn: customerGearItems.personId },
  },
  // The inbox (ADR 20260907-two-way-inbox): what a diver sent the shop, what
  // the shop sent back, and the shelf of found items. The first three are the
  // diver's own by their person id; the date-request reply and the note to a
  // whole departure name no diver, so only the shop's bundle reads them.
  inboundMessages: {
    ...exported(inboundMessages),
    order: [asc(inboundMessages.receivedAt), asc(inboundMessages.id)],
    scope: { shopColumn: inboundMessages.shopId, personColumn: inboundMessages.personId },
  },
  staffReplies: {
    ...exported(staffReplies),
    order: [asc(staffReplies.sentAt), asc(staffReplies.id)],
    scope: { shopColumn: staffReplies.shopId, personColumn: staffReplies.personId },
  },
  interestReplies: {
    ...exported(interestReplies),
    order: [asc(interestReplies.sentAt), asc(interestReplies.id)],
    scope: { shopColumn: interestReplies.shopId },
  },
  departureNotes: {
    ...exported(departureNotes),
    order: [asc(departureNotes.sentAt), asc(departureNotes.id)],
    scope: { shopColumn: departureNotes.shopId },
  },
  lostItems: {
    ...exported(lostItems),
    order: [asc(lostItems.createdAt), asc(lostItems.id)],
    scope: { shopColumn: lostItems.shopId, personColumn: lostItems.personId },
  },
  workOrders: {
    ...exported(workOrders),
    order: [asc(workOrders.receivedAt), asc(workOrders.id)],
    scope: { shopColumn: workOrders.shopId, personColumn: workOrders.personId },
  },
  workOrderItems: {
    ...exported(workOrderItems),
    order: [asc(workOrderItems.createdAt), asc(workOrderItems.id)],
    scope: { shopColumn: workOrderItems.shopId },
  },
  workOrderLines: {
    ...exported(workOrderLines),
    order: [asc(workOrderLines.createdAt), asc(workOrderLines.id)],
    scope: { shopColumn: workOrderLines.shopId },
  },
  workOrderCare: {
    ...exported(workOrderCare),
    order: [asc(workOrderCare.createdAt), asc(workOrderCare.id)],
    scope: { shopColumn: workOrderCare.shopId },
  },
  workOrderEvents: {
    ...exported(workOrderEvents),
    order: [asc(workOrderEvents.seq)],
    scope: { shopColumn: workOrderEvents.shopId },
  },
  preDepartureChecklistItems: {
    ...exported(preDepartureChecklistItems),
    order: [asc(preDepartureChecklistItems.sortOrder), asc(preDepartureChecklistItems.createdAt)],
    scope: { shopColumn: preDepartureChecklistItems.shopId },
  },
  preDepartureCheckEvents: {
    ...exported(preDepartureCheckEvents),
    order: [
      asc(preDepartureCheckEvents.occurredAt),
      asc(preDepartureCheckEvents.createdAt),
      asc(preDepartureCheckEvents.seq),
    ],
    scope: { shopColumn: preDepartureCheckEvents.shopId },
  },
  diveParticipationNotes: {
    ...exported(diveParticipationNotes),
    order: [asc(diveParticipationNotes.recordedAt), asc(diveParticipationNotes.seq)],
    scope: { shopColumn: diveParticipationNotes.shopId },
  },
  rollCallDeckCounts: {
    ...exported(rollCallDeckCounts),
    order: [asc(rollCallDeckCounts.recordedAt), asc(rollCallDeckCounts.seq)],
    scope: { shopColumn: rollCallDeckCounts.shopId },
  },
  courseElearningCodes: {
    ...exported(courseElearningCodes),
    order: [asc(courseElearningCodes.createdAt), asc(courseElearningCodes.id)],
    scope: { shopColumn: courseElearningCodes.shopId },
  },
  boatSnags: {
    ...exported(boatSnags),
    order: [asc(boatSnags.notedAt), asc(boatSnags.id)],
    scope: { shopColumn: boatSnags.shopId },
  },
  // Every "working it anyway", live or taken back (records review S2).
  crewAwayAcknowledgements: {
    ...exported(crewAwayAcknowledgements),
    order: [asc(crewAwayAcknowledgements.createdAt), asc(crewAwayAcknowledgements.id)],
    scope: { shopColumn: crewAwayAcknowledgements.shopId },
  },
  departureBoatSafetySnapshots: {
    ...exported(departureBoatSafetySnapshots),
    order: [asc(departureBoatSafetySnapshots.capturedAt), asc(departureBoatSafetySnapshots.id)],
    scope: { shopColumn: departureBoatSafetySnapshots.shopId },
  },
  courseSessionProgress: {
    ...exported(courseSessionProgress),
    order: [asc(courseSessionProgress.doneAt), asc(courseSessionProgress.id)],
    scope: {
      shopColumn: courseSessionProgress.shopId,
      personColumn: courseSessionProgress.personId,
    },
  },
  computerImportBatches: {
    ...exported(computerImportBatches),
    order: [asc(computerImportBatches.id)],
    scope: {
      shopColumn: computerImportBatches.shopId,
      personColumn: computerImportBatches.personId,
    },
  },
  computerDives: {
    ...exported(computerDives),
    order: [asc(computerDives.id)],
    scope: { shopColumn: computerDives.shopId, personColumn: computerDives.personId },
  },
  computerDiveProfiles: {
    ...exported(computerDiveProfiles),
    order: [asc(computerDiveProfiles.id)],
    scope: { shopColumn: computerDiveProfiles.shopId, personColumn: computerDiveProfiles.personId },
  },
  priorGearAssignments: {
    ...exported(priorGearAssignments),
    order: [asc(priorGearAssignments.assignedFrom), asc(priorGearAssignments.id)],
    scope: { shopColumn: priorGearAssignments.shopId, personColumn: priorGearAssignments.personId },
  },
  priorVisits: {
    ...exported(priorVisits),
    order: [asc(priorVisits.visitedOn), asc(priorVisits.id)],
    scope: { shopColumn: priorVisits.shopId, personColumn: priorVisits.personId },
  },
  importedPaymentHistory: {
    ...exported(importedPaymentHistory),
    order: [asc(importedPaymentHistory.occurredOn), asc(importedPaymentHistory.id)],
    scope: {
      shopColumn: importedPaymentHistory.shopId,
      personColumn: importedPaymentHistory.personId,
    },
  },
  boats: {
    ...exported(boats),
    order: [asc(boats.createdAt), asc(boats.id)],
    scope: { shopColumn: boats.shopId },
  },
  // The shop's trip tags. Plainly a shop record — the
  // shop wrote them and its public schedule shows them — so they leave with
  // the shop (ADR 20260904-reef-all-the-way-down, decision 2). Deleted
  // words ride along with their stamp, the same as every other soft-deleted
  // table in this bundle: trips.csv still points at one by lens_id.
  tripLenses: {
    ...exported(tripLenses),
    order: [asc(tripLenses.createdAt), asc(tripLenses.id)],
    scope: { shopColumn: tripLenses.shopId },
  },
  // The shop's own Spanish for its trips, courses and sites (ADR
  // 20261018-claude-assists): written and edited by its staff, so it leaves
  // with the shop.
  shopTextTranslations: {
    ...exported(shopTextTranslations),
    order: [
      asc(shopTextTranslations.subjectKind),
      asc(shopTextTranslations.subjectId),
      asc(shopTextTranslations.field),
      asc(shopTextTranslations.locale),
      asc(shopTextTranslations.id),
    ],
    scope: { shopColumn: shopTextTranslations.shopId },
  },
} satisfies Record<string, ExportTableRead>;

export type ExportTableKey = keyof typeof EXPORT_TABLES;

type Entry<K extends ExportTableKey> = (typeof EXPORT_TABLES)[K];

/** The rows one entry reads: its table's full select shape. */
export type ExportTableRows<K extends ExportTableKey> = Entry<K>["table"]["$inferSelect"][];

/** Entries the per-diver bundle may read by the diver's own person id. */
type PersonScopedExportTable = {
  [K in ExportTableKey]: Entry<K>["scope"] extends { personColumn: AnyPgColumn } ? K : never;
}[ExportTableKey];

/** Entries the per-diver bundle may read by the diver's own bookings. */
type BookingScopedExportTable = {
  [K in ExportTableKey]: Entry<K>["scope"] extends { bookingColumn: AnyPgColumn } ? K : never;
}[ExportTableKey];

/** Entries a diver's own bundle may read: by their person id, or by their bookings. */
export type DiverScopedExportTable = PersonScopedExportTable | BookingScopedExportTable;

/**
 * **The tips file's rows**: every post-trip tip in the scope, one row per tip
 * with the booking it was left on. A tip is a `booking_checkouts` row whose
 * purpose is `tip`, so this reads that table through its one
 * booking link rather than through `readScoped`; a diver scope reads only
 * tips left on the diver's own bookings.
 */
export async function readTipRows(db: DbExecutor, scope: ExportScope) {
  if (scope.kind === "diver" && scope.bookingIds.length === 0) return [];
  return db
    .select({
      id: tipCheckouts.id,
      bookingId: checkoutBookingsOfEitherPurpose.bookingId,
      status: tipCheckouts.status,
      currency: tipCheckouts.currency,
      amountCents: tipAmountCents,
      stripeSessionId: tipCheckouts.stripeSessionId,
      expiresAt: tipCheckouts.expiresAt,
      completedAt: tipCheckouts.completedAt,
      createdAt: tipCheckouts.createdAt,
    })
    .from(tipCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, tipCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, scope.shopId),
      ),
    )
    .where(
      and(
        eq(tipCheckouts.shopId, scope.shopId),
        scope.kind === "diver"
          ? inArray(checkoutBookingsOfEitherPurpose.bookingId, [...scope.bookingIds])
          : undefined,
      ),
    )
    .orderBy(...unshownOrder(asc(tipCheckouts.createdAt), asc(tipCheckouts.id)));
}

/** How many tips a shop's bundle holds — the settings page's cheap view. */
export async function countShopTips(
  db: DbExecutor,
  shopId: string,
  exclusion?: SQL,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(tipCheckouts)
    .innerJoin(
      checkoutBookingsOfEitherPurpose,
      and(
        eq(checkoutBookingsOfEitherPurpose.checkoutId, tipCheckouts.id),
        eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
      ),
    )
    .where(and(eq(tipCheckouts.shopId, shopId), exclusion));
  return row?.n ?? 0;
}

/**
 * **One file of a bundle**: its name, header and README note, and how to build
 * its rows from what the loader read. The bundles are lists of these
 * (`./shop-files`, `./diver-files`), so a file is written in one
 * place and a loader only reads.
 */
export type ExportFileSpec<Context> = {
  file: string;
  header: string[];
  rows: (context: Context) => CsvValue[][];
  note: string;
};

/** Build every file of a bundle, in list order. */
export function buildExportTables<Context>(
  files: readonly ExportFileSpec<Context>[],
  context: Context,
): ExportTable[] {
  return files.map(({ file, header, rows, note }) => ({ file, header, rows: rows(context), note }));
}
