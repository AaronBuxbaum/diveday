import { and, count, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
import { countRollCallMarks } from "@/db/boarding/roll-call-subject";
import type { DbExecutor } from "@/db/client";
import { queryBatches } from "@/db/platform/query-helpers";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  crewAssignmentRequests,
  crewAvailabilityBlocks,
  deals,
  includingDeleted,
  recapPulses,
  reviewModerationEvents,
  rollCallEventsBothSubjects,
  shops,
  staffShifts,
  tripAssignments,
  tripDives,
  tripRecapPhotos,
  tripReviews,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import { keysOf } from "@/lib/platform/typed-record";
import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { exportCountScope } from "./count-scope";
import { countShopScoped } from "./scoped-read";
import { SHOP_EXPORT_FILES } from "./shop-files";
import { countShopTips, EXPORT_TABLES } from "./tables";

type ExportFile = keyof typeof EXPORT_FILE_NOTES;

/** The files that are one exported table row for row, by the table each counts. */
const ONE_TABLE_FILES = {
  "boats.csv": "boats",
  "trip_lenses.csv": "tripLenses",
  "cards.csv": "cards",
  "certification_junior_reviews.csv": "certificationJuniorReviews",
  "recovery_activities.csv": "recoveryActivities",
  "recovery_activity_offers.csv": "recoveryActivityOffers",
  "recovery_activity_participants.csv": "recoveryActivityParticipants",
  "recovery_activity_events.csv": "recoveryActivityEvents",
  "disruption_recovery_events.csv": "disruptionRecoveryEvents",
  "trip_change_events.csv": "tripChangeEvents",
  "trip_stage_events.csv": "tripStageEvents",
  "safety_drills.csv": "safetyDrills",
  "safety_drill_participants.csv": "safetyDrillParticipants",
  "trip_series.csv": "tripSeries",
  "trip_series_skips.csv": "tripSeriesSkips",
  "trip_series_crew.csv": "tripSeriesCrew",
  "trip_requirements.csv": "tripRequirements",
  "crew_away_acknowledgements.csv": "crewAwayAcknowledgements",
  "staff_credentials.csv": "staffCredentials",
  "staff_credential_history.csv": "staffCredentialHistory",
  "trip_help_requests.csv": "tripHelpRequests",
  "trip_credit_entries.csv": "tripCreditEntries",
  "booking_payment_events.csv": "bookingPaymentEvents",
  "booking_checkouts.csv": "checkoutsOfEitherPurpose",
  "booking_checkout_bookings.csv": "checkoutBookingsOfEitherPurpose",
  "executed_dives.csv": "executedDives",
  "trip_conservation.csv": "tripConservation",
  "trip_sightings.csv": "tripSightings",
  "internal_notes.csv": "internalNotes",
  "incident_reports.csv": "incidentReports",
  "incident_report_people.csv": "incidentReportPeople",
  "incident_report_addenda.csv": "incidentReportAddenda",
  "activity_events.csv": "activityEvents",
  "whatsapp_delivered_usage.csv": "whatsAppDeliveredUsage",
  "notification_deliveries.csv": "notificationDeliveries",
  "interests.csv": "interests",
  "date_request_offer_bookings.csv": "dateRequestOfferBookings",
  "booking_arrival_events.csv": "bookingArrivalEvents",
  "buddy_teams.csv": "buddyTeamMembers",
  "waiver_templates.csv": "waiverTemplates",
  "waiver_materiality_decisions.csv": "waiverMaterialityDecisions",
  "waiver_records.csv": "waiverRecords",
  "waiver_seal_acknowledgements.csv": "waiverSealAcknowledgements",
  "course_forms.csv": "courseForms",
  "course_form_versions.csv": "courseFormVersions",
  "course_form_requirements.csv": "courseFormRequirements",
  "course_form_records.csv": "courseFormRecords",
  "rental_fit.csv": "rentalFitProfiles",
  "gear_items.csv": "gearItems",
  "gear_service_events.csv": "gearServiceEvents",
  "gear_reservations.csv": "gearReservations",
  "customer_gear_items.csv": "customerGearItems",
  "inbound_messages.csv": "inboundMessages",
  "staff_replies.csv": "staffReplies",
  "interest_replies.csv": "interestReplies",
  "departure_notes.csv": "departureNotes",
  "lost_items.csv": "lostItems",
  "work_orders.csv": "workOrders",
  "work_order_items.csv": "workOrderItems",
  "work_order_lines.csv": "workOrderLines",
  "work_order_care.csv": "workOrderCare",
  "work_order_events.csv": "workOrderEvents",
  "pre_departure_checklist_items.csv": "preDepartureChecklistItems",
  "pre_departure_check_events.csv": "preDepartureCheckEvents",
  "roll_call_deck_counts.csv": "rollCallDeckCounts",
  "dive_participation_notes.csv": "diveParticipationNotes",
  "boat_snags.csv": "boatSnags",
  "course_elearning_codes.csv": "courseElearningCodes",
  "departure_boat_safety_snapshots.csv": "departureBoatSafetySnapshots",
  "prior_visits.csv": "priorVisits",
  "course_session_progress.csv": "courseSessionProgress",
  "computer_import_batches.csv": "computerImportBatches",
  "computer_dives.csv": "computerDives",
  "computer_dive_profiles.csv": "computerDiveProfiles",
  "imported_payment_history.csv": "importedPaymentHistory",
  "orders.csv": "orders",
  "order_line_items.csv": "orderLineItems",
  "work_order_bills.csv": "workOrderBills",
  "customer_gear_reminder_settings.csv": "customerGearReminderSettings",
  "dive_sites.csv": "diveSites",
  "dive_site_creatures.csv": "diveSiteCreatures",
  "recap_photos.csv": "recapPhotos",
  "dive_packages.csv": "divePackages",
  "dive_package_entitlements.csv": "divePackageEntitlements",
  "courses.csv": "courses",
  "shop_text_translations.csv": "shopTextTranslations",
} as const satisfies Partial<Record<ExportFile, keyof typeof EXPORT_TABLES>>;

type OneTableFile = keyof typeof ONE_TABLE_FILES;

function isOneTableFile(file: ExportFile): file is OneTableFile {
  return file in ONE_TABLE_FILES;
}

export type ExportFileCount = { file: string; note: string; count: number };

/** Row counts for settings, same file list as the bundle; a sync test keeps them aligned. */
export async function loadShopExportCounts(
  db: DbExecutor,
  shopId: string,
): Promise<ExportFileCount[] | null> {
  const [shop] = await db.select({ id: shops.id }).from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!shop) return null;

  const specification = (file: ExportFile) => {
    const spec = SHOP_EXPORT_FILES.find((entry) => entry.file === file);
    if (!spec) throw new Error(`export count: missing file ${file}`);
    return spec;
  };
  const exclusion = (file: ExportFile, table: Parameters<typeof exportCountScope>[3]) =>
    exportCountScope(db, shopId, specification(file), table);
  const scoped = (file: ExportFile, key: keyof typeof EXPORT_TABLES) =>
    countShopScoped(db, key, shopId, exclusion(file, EXPORT_TABLES[key].table));

  const countOf = async (query: Promise<{ n: number }[]>) => (await query)[0]?.n ?? 0;
  const tripChildCount = (
    file: ExportFile,
    table: typeof tripScheduleDays | typeof tripDives | typeof tripAssignments,
  ) =>
    countOf(
      db
        .select({ n: count() })
        .from(table)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, table.tripId))
        .where(and(eq(tripsWithDeleted.shopId, shopId), exclusion(file, table))),
    );
  const shopRowCount = (
    file: ExportFile,
    table:
      | typeof staffShifts
      | typeof bookings
      | typeof tripRecapPhotos
      | typeof tripReviews
      | typeof recapPulses
      | typeof reviewModerationEvents
      | typeof crewAvailabilityBlocks
      | typeof crewAssignmentRequests,
    only?: SQL,
  ) =>
    countOf(
      db
        .select({ n: count() })
        .from(table)
        .where(and(eq(table.shopId, shopId), only, exclusion(file, table))),
    );
  const peopleCount = await countShopScoped(db, "people", shopId);
  const tasks: Record<Exclude<ExportFile, OneTableFile>, () => Promise<number>> = {
    "shop.csv": async () => 1,
    // One flat import-ready row per person, so the count mirrors people.csv.
    "contacts.csv": async () => peopleCount,
    "people.csv": async () => peopleCount,
    "trips.csv": async () =>
      countOf(
        db
          .select({ n: count() })
          .from(includingDeleted(tripsWithDeleted))
          .where(
            and(eq(tripsWithDeleted.shopId, shopId), exclusion("trips.csv", tripsWithDeleted)),
          ),
      ),
    "trip_schedule_days.csv": async () =>
      tripChildCount("trip_schedule_days.csv", tripScheduleDays),
    "trip_dives.csv": async () => tripChildCount("trip_dives.csv", tripDives),
    "trip_assignments.csv": async () => tripChildCount("trip_assignments.csv", tripAssignments),
    "staff_shifts.csv": async () => shopRowCount("staff_shifts.csv", staffShifts),
    "crew_availability_blocks.csv": async () =>
      shopRowCount(
        "crew_availability_blocks.csv",
        crewAvailabilityBlocks,
        isNull(crewAvailabilityBlocks.deletedAt),
      ),
    "crew_assignment_requests.csv": async () =>
      shopRowCount(
        "crew_assignment_requests.csv",
        crewAssignmentRequests,
        isNull(crewAssignmentRequests.deletedAt),
      ),
    "bookings.csv": async () => shopRowCount("bookings.csv", bookings),
    "trip_last_minute_promos.csv": async () =>
      countDeals(db, shopId, "trip", exclusion("trip_last_minute_promos.csv", deals)),
    "roll_call_events.csv": async () =>
      countRollCallMarks(
        db,
        shopId,
        "seat",
        exclusion("roll_call_events.csv", rollCallEventsBothSubjects),
      ),
    "roll_call_crew_events.csv": async () =>
      countRollCallMarks(
        db,
        shopId,
        "crew",
        exclusion("roll_call_crew_events.csv", rollCallEventsBothSubjects),
      ),

    "tips.csv": async () =>
      countShopTips(
        db,
        shopId,
        exclusion("tips.csv", { bookingId: checkoutBookingsOfEitherPurpose.bookingId }),
      ),
    "trip_recap_photos.csv": async () => shopRowCount("trip_recap_photos.csv", tripRecapPhotos),
    "trip_reviews.csv": async () => shopRowCount("trip_reviews.csv", tripReviews),
    "recap_pulses.csv": async () => shopRowCount("recap_pulses.csv", recapPulses),
    "review_moderation_events.csv": async () =>
      shopRowCount("review_moderation_events.csv", reviewModerationEvents),
    "shop_promo_codes.csv": async () =>
      countDeals(db, shopId, "shop", exclusion("shop_promo_codes.csv", deals)),
  };

  return queryBatches(
    db,
    keysOf(EXPORT_FILE_NOTES).map((file) => async () => ({
      file,
      note: EXPORT_FILE_NOTES[file],
      count: isOneTableFile(file) ? await scoped(file, ONE_TABLE_FILES[file]) : await tasks[file](),
    })),
    4,
  );
}

/** How many of the shop's deals land in one of the two files `deals` splits into. */
async function countDeals(
  db: DbExecutor,
  shopId: string,
  kind: "shop" | "trip",
  exclusion?: SQL,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(deals)
    .where(
      and(
        eq(deals.shopId, shopId),
        kind === "shop" ? isNull(deals.tripId) : isNotNull(deals.tripId),
        exclusion,
      ),
    );
  return row?.n ?? 0;
}
