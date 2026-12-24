import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  INCIDENT_HANDOVER_KINDS,
  INCIDENT_INVOLVEMENTS,
  INCIDENT_KINDS,
  INCIDENT_SEVERITIES,
} from "@/lib/safety/incident-reports";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey, type TableExtras } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { diveSites } from "./dive-sites";
import { tripsWithDeleted } from "./trips";

/**
 * **The shop's own account of something that went wrong on a departure** (ADR
 * 20261012-incident-reports). Personal and medical data: kept seven years, exported, and redacted
 * by erasure. A record, never a gate.
 */

export const incidentReportStatus = pgEnum("incident_report_status", ["draft", "filed"]);

/**
 * Who took the person over. `none`: they stayed with the crew; `diver`: released on scene. Null is
 * unanswered.
 */
export const incidentHandoverKind = pgEnum("incident_handover_kind", INCIDENT_HANDOVER_KINDS);

/**
 * A missing diver and a fatality are their own kinds. Null on a draft; filing needs it.
 */
export const incidentKind = pgEnum("incident_kind", INCIDENT_KINDS);

/**
 * In the crew's own judgement, never a clinical scale. Null until answered; filing needs it.
 */
export const incidentSeverity = pgEnum("incident_severity", INCIDENT_SEVERITIES);

export const incidentInvolvement = pgEnum("incident_involvement", INCIDENT_INVOLVEMENTS);

export const incidentReports = pgTable(
  "incident_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    status: incidentReportStatus("status").notNull().default("draft"),
    /** Shown in the shop's zone; stored as an instant. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    /** Or `location_text` for anywhere else. */
    diveSiteId: uuid("dive_site_id"),
    locationText: text("location_text"),
    whatHappened: text("what_happened"),
    kind: incidentKind("kind"),
    severity: incidentSeverity("severity"),
    /**
     * **Null until answered**: an insurer reads "no oxygen" and "nobody said" differently.
     */
    firstAidGiven: boolean("first_aid_given"),
    oxygenGiven: boolean("oxygen_given"),
    oxygenMinutes: integer("oxygen_minutes"),
    emergencyServicesCalled: boolean("emergency_services_called"),
    handoverKind: incidentHandoverKind("handover_kind"),
    handoverDetail: text("handover_detail"),
    handedOverAt: timestamp("handed_over_at", { withTimezone: true }),
    followUp: text("follow_up"),
    createdByPersonId: uuid("created_by_person_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
    filedAt: timestamp("filed_at", { withTimezone: true }),
    filedByPersonId: uuid("filed_by_person_id"),
    /**
     * **A discarded draft** (soft). Only a draft can be discarded; a filed report is amend-only.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * **A legal hold**: the retention prune skips it and it cannot be discarded
     * (ADR 20261012-incident-reports).
     */
    legalHoldAt: timestamp("legal_hold_at", { withTimezone: true }),
    /**
     * **The missing-diver alert's lease** (H-20261016-missing-diver-report-alerts), so two passes never
     * send at once; not proof of a send, and a stale lease is retaken. `missing_alert_sent_at` says the
     * owners were told.
     */
    missingAlertLeaseUntil: timestamp("missing_alert_lease_until", { withTimezone: true }),
    missingAlertLeaseToken: uuid("missing_alert_lease_token"),
    /**
     * When every active owner's alert was sent; until then the page says "Not reached yet".
     */
    missingAlertSentAt: timestamp("missing_alert_sent_at", { withTimezone: true }),
    /**
     * **"Missing diver, alert owners now"** from roll call: alerts before the report is filled in. A
     * raised report is never discarded.
     */
    missingAlertRaisedAt: timestamp("missing_alert_raised_at", { withTimezone: true }),
    missingAlertRaisedByPersonId: uuid("missing_alert_raised_by_person_id"),
    /**
     * The raised report's affected person row; the FK keeps it while this points at it.
     */
    missingSubjectRowId: uuid("missing_subject_row_id").references(
      (): AnyPgColumn => incidentReportPeople.id,
    ),
    /**
     * **The diver was found**: stops unsent alerts and sends one all-clear. Never undone; missing again
     * is a new report.
     */
    missingFoundAt: timestamp("missing_found_at", { withTimezone: true }),
    missingFoundByPersonId: uuid("missing_found_by_person_id"),
    /**
     * First all-clear attempt, never cleared; not proof of a send.
     */
    missingAllClearClaimedAt: timestamp("missing_all_clear_claimed_at", { withTimezone: true }),
    /**
     * Null while any owner is still owed an all-clear.
     */
    missingAllClearSentAt: timestamp("missing_all_clear_sent_at", { withTimezone: true }),
    /**
     * The all-clear's lease: one run at a time; a dead run's lease runs out.
     */
    missingAllClearLeaseUntil: timestamp("missing_all_clear_lease_until", { withTimezone: true }),
    missingAllClearLeaseToken: uuid("missing_all_clear_lease_token"),
    /** Named on the departure log. */
    deletedByPersonId: uuid("deleted_by_person_id"),
  },
  (table): TableExtras => [
    index("incident_reports_shop_trip_idx")
      .on(table.shopId, table.tripId, table.createdAt)
      .where(sql`${table.deletedAt} is null`),
    index("incident_reports_live_drafts_idx")
      .on(table.shopId, table.createdAt)
      .where(sql`${table.status} = 'draft' and ${table.deletedAt} is null`),
    check(
      "incident_reports_deleted_by_whom",
      sql`(${table.deletedAt} is null) = (${table.deletedByPersonId} is null)`,
    ),
    index("incident_reports_shop_occurred_idx").on(table.shopId, table.occurredAt),
    // The people FKs that erasure and a merge check.
    index("incident_reports_raised_by_idx")
      .on(table.missingAlertRaisedByPersonId)
      .where(sql`${table.missingAlertRaisedByPersonId} is not null`),
    index("incident_reports_found_by_idx")
      .on(table.missingFoundByPersonId)
      .where(sql`${table.missingFoundByPersonId} is not null`),
    check(
      "incident_reports_only_a_draft_is_discarded",
      sql`${table.deletedAt} is null or ${table.status} = 'draft'`,
    ),
    check(
      "incident_reports_raised_by_whom",
      sql`(${table.missingAlertRaisedAt} is null) = (${table.missingAlertRaisedByPersonId} is null)`,
    ),
    check(
      "incident_reports_found_by_whom",
      sql`(${table.missingFoundAt} is null) = (${table.missingFoundByPersonId} is null)`,
    ),
    // Only a missing-diver report raises or finds, and only a raised or filed one is found.
    check(
      "incident_reports_missing_only",
      sql`(${table.missingAlertRaisedAt} is null and ${table.missingFoundAt} is null)
        or ${table.kind} = 'missing_diver'`,
    ),
    check(
      "incident_reports_found_after_alert",
      sql`${table.missingFoundAt} is null or ${table.missingAlertRaisedAt} is not null
        or ${table.status} = 'filed'`,
    ),
    check(
      "incident_reports_raised_names_its_subject",
      sql`${table.missingAlertRaisedAt} is null or ${table.missingSubjectRowId} is not null`,
    ),
    check(
      "incident_reports_a_raised_report_is_kept",
      sql`${table.missingAlertRaisedAt} is null or ${table.deletedAt} is null`,
    ),
    check(
      "incident_reports_a_held_report_is_kept",
      sql`${table.legalHoldAt} is null or ${table.deletedAt} is null`,
    ),
    check(
      "incident_reports_oxygen_minutes",
      sql`${table.oxygenMinutes} is null or (${table.oxygenGiven} is true and ${table.oxygenMinutes} between 1 and 1440)`,
    ),
    // Filing is refused without these: when, where, what, the three answers, and the handover.
    check(
      "incident_reports_filed_complete",
      sql`${table.status} = 'draft' or (
        ${table.filedAt} is not null and ${table.filedByPersonId} is not null
        and ${table.occurredAt} is not null and ${table.whatHappened} is not null
        and ${table.firstAidGiven} is not null and ${table.oxygenGiven} is not null
        and ${table.emergencyServicesCalled} is not null
        and (${table.diveSiteId} is not null or ${table.locationText} is not null)
        and (${table.handoverKind} is not null
          or (${table.emergencyServicesCalled} is false and ${table.oxygenGiven} is false))
      )`,
    ),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.filedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.missingAlertRaisedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.missingFoundByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.diveSiteId, diveSites),
    sameShopKey(table.shopId, table.missingSubjectRowId, incidentReportPeople),
    uniqueIndex("incident_reports_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * A person in the incident: a booking, a staff person row, or a name, exactly one. Names are read
 * live, so erasure reaches every report.
 */
export const incidentReportPeople = pgTable(
  "incident_report_people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    reportId: uuid("report_id").notNull(),
    bookingId: uuid("booking_id"),
    personId: uuid("person_id"),
    outsiderName: text("outsider_name"),
    involvement: incidentInvolvement("involvement").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table): TableExtras => [
    index("incident_report_people_report_idx").on(table.reportId, table.createdAt),
    index("incident_report_people_booking_idx").on(table.bookingId),
    // The people FK that erasure and a merge check.
    index("incident_report_people_person_idx")
      .on(table.personId)
      .where(sql`${table.personId} is not null`),
    check(
      "incident_report_people_one_subject",
      sql`num_nonnulls(${table.bookingId}, ${table.personId}, ${table.outsiderName}) = 1`,
    ),
    check(
      "incident_report_people_outsider_name_length",
      sql`${table.outsiderName} is null or length(${table.outsiderName}) <= 200`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.reportId, incidentReports, { onDelete: "cascade" }),
    uniqueIndex("incident_report_people_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** Append-only, dated and attributed. */
export const incidentReportAddenda = pgTable(
  "incident_report_addenda",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    reportId: uuid("report_id").notNull(),
    body: text("body").notNull(),
    authorPersonId: uuid("author_person_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("incident_report_addenda_report_idx").on(table.reportId, table.createdAt),
    check("incident_report_addenda_body_not_blank", sql`length(trim(${table.body})) > 0`),
    check("incident_report_addenda_body_length", sql`length(${table.body}) <= 5000`),
    sameShopKey(table.shopId, table.authorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.reportId, incidentReports, { onDelete: "cascade" }),
  ],
);

/**
 * **Who a missing-diver report's alarm and all-clear went to**, one row per owner; Found's all-clear
 * goes to these rows, never the owner list as it stands then. A row left attempting (a crash
 * mid-send) also gets the all-clear, the safe side. The text columns are claims taken before the
 * send and never let go (H-20261220-text-owners-missing-diver).
 */
export const incidentAlertRecipients = pgTable(
  "incident_alert_recipients",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    reportId: uuid("report_id").notNull(),
    personId: uuid("person_id").notNull(),
    alarmAttemptingAt: timestamp("alarm_attempting_at", { withTimezone: true }),
    alarmReachedAt: timestamp("alarm_reached_at", { withTimezone: true }),
    alarmTextClaimedAt: timestamp("alarm_text_claimed_at", { withTimezone: true }),
    allClearSentAt: timestamp("all_clear_sent_at", { withTimezone: true }),
    allClearTextClaimedAt: timestamp("all_clear_text_claimed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.reportId, table.personId] }),
    index("incident_alert_recipients_person_idx").on(table.personId),
    check(
      "incident_alert_recipients_cleared_by_text_after_alarm",
      sql`${table.allClearTextClaimedAt} is null or ${table.alarmTextClaimedAt} is not null`,
    ),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.reportId, incidentReports, { onDelete: "cascade" }),
  ],
);
