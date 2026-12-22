import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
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
import { CREW_NOTICE_CHANGES } from "@/lib/crew-and-boats/crew-notices";
import { TRIP_CREW_ROLES } from "@/lib/crew-and-boats/crew-roles";
import { appNowTimestamp, sameShopKey } from "./columns";
import { certificationStatus, peopleWithRemoved, shops } from "./core";
import { tripSeries, tripsWithDeleted } from "./trips";

export const staffCredentialKind = pgEnum("staff_credential_kind", [
  "instructor_rating",
  "assistant_instructor_rating",
  "divemaster_rating",
  "liability_insurance",
  "first_aid_cpr",
  "oxygen_provider",
  "captains_licence",
  "other",
]);

/**
 * Staff-owned evidence; never an assignment or booking gate (H-20260825-staff-credentials-renewal-clock).
 * A lapsed rating narrows only the supervision claim (`lapsedRungs`).
 */
export const staffCredentials = pgTable(
  "staff_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    kind: staffCredentialKind("kind").notNull(),
    name: text("name").notNull(),
    issuingBody: text("issuing_body"),
    identifier: text("identifier"),
    issuedAt: date("issued_at", { mode: "string" }),
    renewsAt: date("renews_at", { mode: "string" }),
    revision: integer("revision").notNull().default(0),
    status: certificationStatus("status").notNull().default("pending"),
    reviewNote: text("review_note"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedByPersonId: uuid("reviewed_by_person_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("staff_credentials_shop_person_idx").on(table.shopId, table.personId),
    index("staff_credentials_renewal_idx").on(table.shopId, table.renewsAt),
    uniqueIndex("staff_credentials_live_identity_unique")
      .on(table.shopId, table.personId, table.kind, sql`lower(${table.identifier})`)
      .where(sql`${table.deletedAt} is null`),
    check(
      "staff_credentials_renewal_after_issue",
      sql`${table.issuedAt} is null or ${table.renewsAt} is null or ${table.renewsAt} >= ${table.issuedAt}`,
    ),
    sameShopKey(table.shopId, table.reviewedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    uniqueIndex("staff_credentials_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** A baseline begins history without inventing an earlier state. */
export const staffCredentialHistory = pgTable(
  "staff_credential_history",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    credentialId: uuid("credential_id").notNull(),
    event: text("event", {
      enum: ["created", "baseline", "renewed", "corrected", "deleted"],
    }).notNull(),
    kind: staffCredentialKind("kind").notNull(),
    issuedAt: date("issued_at", { mode: "string" }),
    renewsAt: date("renews_at", { mode: "string" }),
    active: boolean("active").notNull(),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
  },
  (table) => [
    index("staff_credential_history_shop_credential_idx").on(
      table.shopId,
      table.credentialId,
      table.seq,
    ),
    sameShopKey(table.shopId, table.credentialId, staffCredentials, { onDelete: "cascade" }),
  ],
);

/**
 * What a person is rostered to do on one trip: a subset of `person_role`. `assistant_instructor` is
 * a rating, not a job, so it is not here.
 */
export const tripAssignmentRole = pgEnum("trip_assignment_role", TRIP_CREW_ROLES);

export const tripAssignments = pgTable(
  "trip_assignments",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    tripId: uuid("trip_id").notNull(),
    personId: uuid("person_id").notNull(),
    /** Changed on removal and reassignment. */
    offlineIncarnation: uuid("offline_incarnation").notNull().defaultRandom(),
    /**
     * The job on this sailing, or null for not specified (ADR 20260803-per-trip-crew-role), which
     * counts by shop-wide inference (`inWaterCrewRole`). It can only narrow a person's worth to the
     * ratio: a roster must never mint a credential.
     */
    tripRole: tripAssignmentRole("trip_role"),
    /**
     * Who rostered this person in this role; a gate that trusts the roster (clearing a training mark
     * with forms owed) reads it, so nobody can roster themselves into that trust.
     */
    assignedByPersonId: uuid("assigned_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    coverAskedAt: timestamp("cover_asked_at", { withTimezone: true }),
    /** A plan, not evidence of an underwater group. */
    trainingPlanInstructorPersonId: uuid("training_plan_instructor_person_id"),
    trainingPlanByPersonId: uuid("training_plan_by_person_id"),
    trainingPlanAt: timestamp("training_plan_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.tripId, table.personId] }),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.assignedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.trainingPlanInstructorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.trainingPlanByPersonId, peopleWithRemoved),
    // Crew-clash reads go by person; the primary key leads with the trip.
    index("trip_assignments_person_idx").on(table.personId),
    index("trip_assignments_assigned_by_idx").on(table.assignedByPersonId),
    index("trip_assignments_training_plan_instructor_idx").on(table.trainingPlanInstructorPersonId),
    index("trip_assignments_training_plan_by_idx").on(table.trainingPlanByPersonId),
  ],
);

/**
 * **A repeating trip's standing crew** (ADR 20260810-open-ended-recurring-trips): the horizon roll
 * seats each person on a new date if still on staff and free (`seatStandingCrew`). Replaced as a set.
 */
export const tripSeriesCrew = pgTable(
  "trip_series_crew",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    seriesId: uuid("series_id").notNull(),
    personId: uuid("person_id").notNull(),
    /** Null is not specified, as on `trip_assignments`. */
    tripRole: tripAssignmentRole("trip_role"),
  },
  (table) => [
    primaryKey({ columns: [table.seriesId, table.personId] }),
    index("trip_series_crew_shop_idx").on(table.shopId),
    index("trip_series_crew_person_idx").on(table.personId),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.seriesId, tripSeries),
  ],
);

/** Trip assignments remain the authoritative crew list. */
export const staffShifts = pgTable(
  "staff_shifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    note: text("note"),
    createdByPersonId: uuid("created_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("staff_shifts_shop_starts_idx").on(table.shopId, table.startsAt),
    index("staff_shifts_person_starts_idx").on(table.personId, table.startsAt),
    check("staff_shifts_ends_after_starts", sql`${table.endsAt} > ${table.startsAt}`),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
  ],
);

/**
 * **A range of days a crew member has said they are away**: inclusive shop-local dates, never
 * instants. It informs and never gates: it refuses only the person's own request and warns on an
 * overlapping assignment.
 */
export const crewAvailabilityBlocks = pgTable(
  "crew_availability_blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** They own this row. */
    personId: uuid("person_id").notNull(),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    /** Inclusive. */
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    note: text("note"),
    /**
     * `approved` is every row an owner or manager writes, and a crew member's own when the shop asks
     * no OK; `declined` counts as nothing outside the requester's own tab.
     */
    status: text("status")
      .$type<"pending" | "approved" | "declined">()
      .notNull()
      .default("approved"),
    /** Null while pending, and for a row nobody had to answer. */
    decidedByPersonId: uuid("decided_by_person_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Shown to the requester. */
    decisionNote: text("decision_note"),
    /** The crew member, or an owner recording it for them. */
    createdByPersonId: uuid("created_by_person_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "crew_availability_blocks_status_known",
      sql`${table.status} in ('pending', 'approved', 'declined')`,
    ),
    index("crew_availability_blocks_shop_person_idx")
      .on(table.shopId, table.personId, table.startsOn)
      .where(sql`deleted_at is null`),
    index("crew_availability_blocks_shop_range_idx")
      .on(table.shopId, table.startsOn, table.endsOn)
      .where(sql`deleted_at is null`),
    check("crew_availability_blocks_ends_on_or_after", sql`${table.endsOn} >= ${table.startsOn}`),
    sameShopKey(table.shopId, table.decidedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

/**
 * **"Working it anyway"**: a staffer says an away crew member works this departure; it clears its
 * `crew_away` marks only. A crew or date change soft-deletes it, and a later day away is not
 * covered. Nobody can say it about themself.
 */
export const crewAwayAcknowledgements = pgTable(
  "crew_away_acknowledgements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    tripId: uuid("trip_id").notNull(),
    personId: uuid("person_id").notNull(),
    acknowledgedByPersonId: uuid("acknowledged_by_person_id").references(
      () => peopleWithRemoved.id,
      {
        onDelete: "set null",
      },
    ),
    createdAt: appNowTimestamp("created_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * Who said "no longer working it"; null when a crew or date change cleared it.
     */
    clearedByPersonId: uuid("cleared_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    uniqueIndex("crew_away_acknowledgements_live_uidx")
      .on(table.tripId, table.personId)
      .where(sql`deleted_at is null`),
    index("crew_away_acknowledgements_shop_trip_idx")
      .on(table.shopId, table.tripId)
      .where(sql`deleted_at is null`),
    index("crew_away_acknowledgements_person_idx").on(table.personId),
    index("crew_away_acknowledgements_acknowledged_by_idx").on(table.acknowledgedByPersonId),
    index("crew_away_acknowledgements_cleared_by_idx").on(table.clearedByPersonId),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.acknowledgedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.clearedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted, { onDelete: "cascade" }),
  ],
);

/**
 * Null means still waiting.
 */
export const crewRequestDecision = pgEnum("crew_request_decision", ["approved", "declined"]);

/**
 * **A crew member asking to work one departure**: approving runs `changeTripCrew`, so every rule
 * applies; never a second path onto a boat. A decided row is kept; withdrawing is a soft delete.
 */
export const crewAssignmentRequests = pgTable(
  "crew_assignment_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    /** They own this row. */
    personId: uuid("person_id").notNull(),
    requestedAt: appNowTimestamp("requested_at").notNull(),
    decision: crewRequestDecision("decision"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedByPersonId: uuid("decided_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    // One live ask per person per departure, held under a race by the partial unique index.
    uniqueIndex("crew_assignment_requests_live_idx")
      .on(table.tripId, table.personId)
      .where(sql`deleted_at is null`),
    index("crew_assignment_requests_shop_trip_idx").on(table.shopId, table.tripId),
    index("crew_assignment_requests_shop_person_idx").on(table.shopId, table.personId),
    check(
      "crew_assignment_requests_decided_together",
      sql`(${table.decision} is null) = (${table.decidedAt} is null)
        and (${table.decision} is null) = (${table.decidedByPersonId} is null)`,
    ),
    sameShopKey(table.shopId, table.decidedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

export const crewNoticeChange = pgEnum("crew_notice_change", CREW_NOTICE_CHANGES);

/**
 * So a row is never settled in silence (ADR 20261009-crew-hear-about-their-boats).
 */
export const crewNoticeOutcome = pgEnum("crew_notice_outcome", [
  "sent",
  "failed",
  "netted",
  "skipped",
  "no_recipient",
  "demo",
]);

/**
 * **Crew news waiting to be told** (ADR 20261009-crew-hear-about-their-boats), written with the
 * change and never about the staffer's own act. Once the crew is still for the settle window, one
 * pass nets them per departure and sends one message.
 */
export const crewNotices = pgTable(
  "crew_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull(),
    tripId: uuid("trip_id").notNull(),
    change: crewNoticeChange("change").notNull(),
    /**
     * On `time_moved`: the start before the move.
     */
    previousStartsAt: timestamp("previous_starts_at", { withTimezone: true }),
    /** Null when no person did. */
    actorPersonId: uuid("actor_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    createdAt: appNowTimestamp("created_at").notNull(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    outcome: crewNoticeOutcome("outcome"),
    /**
     * Write order: netting needs it, and `created_at` can tie.
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    index("crew_notices_pending_idx")
      .on(table.shopId, table.personId, table.seq)
      .where(sql`settled_at is null`),
    index("crew_notices_person_idx").on(table.personId),
    index("crew_notices_trip_idx").on(table.tripId),
    index("crew_notices_actor_idx").on(table.actorPersonId),
    index("crew_notices_settled_idx").on(table.settledAt),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.actorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved, { onDelete: "cascade" }),
  ],
);

export type CrewNoticeChangeValue = (typeof crewNoticeChange.enumValues)[number];
export type CrewNoticeOutcomeValue = (typeof crewNoticeOutcome.enumValues)[number];

export type TripAssignmentRole = (typeof tripAssignmentRole.enumValues)[number];

export type StaffCredential = typeof staffCredentials.$inferSelect;

export type StaffCredentialKind = (typeof staffCredentialKind.enumValues)[number];
