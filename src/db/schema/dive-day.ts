import { eq, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  pgView,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { DIVE_PARTICIPATIONS } from "@/lib/after-the-dive/dive-participation";
import { SNAG_NOTE_MAX } from "@/lib/boarding/pre-departure-check";
import {
  ROLL_CALL_EVENT_STATUSES,
  ROLL_CALL_SUBJECT_KINDS,
  type RollCallCheckpoint,
} from "@/lib/boarding/roll-call";
import {
  capturedCards,
  crewCredentials,
  readinessBlockers,
} from "@/lib/boarding/roll-call-evidence-shape";
import type { RecoveryOutcome } from "@/lib/trips/disruption-recovery";
import { boats } from "./boats";
import { bookings } from "./bookings";
import { appNowTimestamp, checkpointKnown, sameShopKey, seatOnItsTrip } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { jsonOf, textList } from "./json";
import { tripsWithDeleted } from "./trips";

/** Append-only original statements. Ordinary withdrawal names one target;
 * deliberate conflict reconciliation separately names the observed frontier. */

export const rollCallStatus = pgEnum("roll_call_status", ROLL_CALL_EVENT_STATUSES);

export const rollCallSource = pgEnum("roll_call_source", ["live", "offline"]);

/** Seat or crew (`ROLL_CALL_SUBJECT_KINDS`). */
export const rollCallSubjectKind = pgEnum("roll_call_subject_kind", ROLL_CALL_SUBJECT_KINDS);

/**
 * Append-only safety history, one row per tap; absence is still awaiting roll call, and the
 * newest row per (trip, checkpoint, subject) is the current state. Why:
 * `docs/engineering/code-notes/db-schema-dive-day.md`, "rollCallEventsBothSubjects".
 */
export const rollCallEventsBothSubjects = pgTable(
  "roll_call_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    /**
     * No default, so a writer that forgets fails instead of writing a diver row.
     */
    subjectKind: rollCallSubjectKind("subject_kind").notNull(),
    /** Set exactly when `subject_kind = 'seat'`. */
    bookingId: uuid("booking_id"),
    /**
     * Set exactly when `subject_kind = 'crew'`; writers prove the person is assigned to the trip.
     */
    crewPersonId: uuid("crew_person_id"),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    status: rollCallStatus("effective_status").notNull(),
    /** The crew's original intent; `status` is the separately maintained risk projection. */
    statementStatus: rollCallStatus("statement_status").notNull(),
    /** Authenticated capture generations, present only for a verified offline observation. */
    offlineMeetingGeneration: integer("offline_meeting_generation"),
    offlineAssignmentGeneration: integer("offline_assignment_generation"),
    offlineCrewAssignmentId: uuid("offline_crew_assignment_id"),
    /** Raw tap intent for replay validation; null on retained opaque evidence. */
    captureContext: jsonOf(
      "capture_context",
      z.object({
        /** Set only after a signed offline witness was verified. */
        offlineSnapshotId: z.string().optional(),
        offlineWitnessFrontier: textList.optional(),
        liveRecountVerified: z.boolean().optional(),
        occurredAt: z.string().optional(),
        meetingDay: z.number().optional(),
        retractsEventId: z.string().optional(),
        retractsClientEventId: z.string().optional(),
        /** Explicit physical observation, preserving the independent readiness gate. */
        physicalPresenceOnly: z.boolean().optional(),
      }),
    ),
    /** Stable evidence IDs actually observed when the crew tapped; null proves no basis. */
    observedEvidenceIds: jsonOf("observed_evidence_ids", textList),
    reconcilesEvidence: boolean("reconciles_evidence").notNull().default(false),
    /** Effective day scope; -1 is unknown. Raw selected day stays in captureContext. */
    meetingDay: integer("meeting_day"),
    /** Materialized frontier for the subject/checkpoint/day, never the global sequence. */
    causalFrontier: jsonOf("causal_frontier", textList).notNull(),
    evidenceConflict: boolean("evidence_conflict").notNull().default(false),
    evidenceOrderingUnknown: boolean("evidence_ordering_unknown").notNull().default(false),

    /** `departure` or `after_dive_N`; validated against the trip's planned dive count. */
    checkpoint: text("checkpoint").$type<RollCallCheckpoint>().notNull().default("departure"),
    source: rollCallSource("source").notNull().default("live"),
    /**
     * Idempotency key; seat and crew share one namespace, and the sync still checks the stored row's
     * subject before treating a key as applied.
     */
    clientEventId: uuid("client_event_id"),
    /**
     * **The event a `cleared` takes back** (ADR 20260815-an-offline-retraction-names-its-target),
     * written only once proved to be the mark shown, so an undo reaches an earlier meeting day.
     */
    retractsEventId: uuid("retracts_event_id").references(
      (): AnyPgColumn => rollCallEventsBothSubjects.id,
    ),
    /**
     * Which encrypted snapshot supplied offline readiness evidence; seat rows only.
     */
    offlineSnapshotSavedAt: timestamp("offline_snapshot_saved_at", { withTimezone: true }),
    /**
     * What a crew member observed about someone unaccounted for
     * (ADR 20260828-a-missing-diver-gets-a-sentence); after-dive checkpoints only
     * (`rollCallNoteAllowed`). Written with the event, never edited.
     */
    note: text("note"),
    /**
     * **What readiness said when this diver was counted aboard**
     * (ADR 20261015-roll-call-records-readiness), on a seat's `boarded` event only. A record, never a
     * gate.
     */
    readinessStatus: text("readiness_status"),
    /** The card evidence captured in a seat's live boarding INSERT; null means unavailable. */
    certificationSnapshot: jsonOf("certification_snapshot", capturedCards),
    /** The app clock before the statement that reads the cards. */
    certificationSnapshotStartedAt: timestamp("certification_snapshot_started_at", {
      withTimezone: true,
    }),
    /** Can be later than the snapshot it read. */
    certificationSnapshotCapturedAt: timestamp("certification_snapshot_captured_at", {
      withTimezone: true,
    }),
    /** Null unless the snapshot is `blocked`. */
    readinessBlockers: jsonOf("readiness_blockers", readinessBlockers),
    /**
     * The credential state observed at a crew member's boarding; crew rows only.
     */
    credentialSnapshot: jsonOf("credential_snapshot", crewCredentials),
    credentialSnapshotStartedAt: timestamp("credential_snapshot_started_at", {
      withTimezone: true,
    }),
    credentialSnapshotCapturedAt: timestamp("credential_snapshot_captured_at", {
      withTimezone: true,
    }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    /**
     * **The final tiebreak on every roll-call read**
     * (ADR 20260815-roll-call-order-is-a-property-of-the-data). Why:
     * `docs/engineering/code-notes/db-schema-dive-day.md`, "seq".
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    seatOnItsTrip(table.shopId, table.tripId, table.bookingId, bookings),
    // Person first, so deleting a person probes each FK by index (`people-fk-indexes.test.ts`).
    index("roll_call_events_recorded_by_person_id_idx").on(table.recordedByPersonId),
    checkpointKnown("roll_call_events_checkpoint_known", table.checkpoint),
    index("roll_call_events_crew_person_id_idx").on(table.crewPersonId),
    // The self-reference's probe on a demo shop's ledger delete.
    index("roll_call_events_retracts_event_id_idx").on(table.retractsEventId),
    index("roll_call_events_shop_trip_checkpoint_booking_occurred_idx")
      .on(table.shopId, table.tripId, table.checkpoint, table.bookingId, table.occurredAt)
      .where(sql`${table.subjectKind} = 'seat'`),
    index("roll_call_events_shop_trip_checkpoint_crew_occurred_idx")
      .on(table.shopId, table.tripId, table.checkpoint, table.crewPersonId, table.occurredAt)
      .where(sql`${table.subjectKind} = 'crew'`),
    uniqueIndex("roll_call_events_shop_client_event_unique").on(table.shopId, table.clientEventId),
    check(
      "roll_call_events_subject",
      sql`(${table.subjectKind} = 'seat' and ${table.bookingId} is not null and ${table.crewPersonId} is null) or (${table.subjectKind} = 'crew' and ${table.crewPersonId} is not null and ${table.bookingId} is null)`,
    ),
    check(
      "roll_call_events_retracts_only_cleared",
      sql`${table.retractsEventId} is null or coalesce(${table.statementStatus}, ${table.status}) = 'cleared'`,
    ),
    check(
      "roll_call_events_offline_snapshot_seat_only",
      sql`${table.offlineSnapshotSavedAt} is null or ${table.subjectKind} = 'seat'`,
    ),
    check(
      "roll_call_events_certification_snapshot_shape",
      sql`(${table.certificationSnapshot} is null and ${table.certificationSnapshotStartedAt} is null and ${table.certificationSnapshotCapturedAt} is null) or (${table.certificationSnapshot} is not null and ${table.certificationSnapshotStartedAt} is not null and ${table.certificationSnapshotCapturedAt} is not null and ${table.certificationSnapshotStartedAt} <= ${table.certificationSnapshotCapturedAt} and ${table.subjectKind} = 'seat' and coalesce(${table.statementStatus}, ${table.status}) = 'boarded' and ${table.checkpoint} = 'departure' and ${table.source} = 'live' and jsonb_typeof(${table.certificationSnapshot}) = 'array')`,
    ),
    check(
      "roll_call_events_readiness_snapshot_shape",
      sql`(${table.readinessStatus} is null and ${table.readinessBlockers} is null) or (${table.subjectKind} = 'seat' and coalesce(${table.statementStatus}, ${table.status}) = 'boarded' and ${table.readinessStatus} in ('ready', 'blocked'))`,
    ),
    check(
      "roll_call_events_credential_snapshot_shape",
      sql`(${table.credentialSnapshot} is null and ${table.credentialSnapshotStartedAt} is null and ${table.credentialSnapshotCapturedAt} is null) or (${table.credentialSnapshot} is not null and ${table.credentialSnapshotStartedAt} is not null and ${table.credentialSnapshotCapturedAt} is not null and ${table.credentialSnapshotStartedAt} <= ${table.credentialSnapshotCapturedAt} and ${table.subjectKind} = 'crew' and coalesce(${table.statementStatus}, ${table.status}) = 'boarded' and ${table.checkpoint} = 'departure' and ${table.source} = 'live' and jsonb_typeof(${table.credentialSnapshot}) = 'array')`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.crewPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.retractsEventId, table),
    uniqueIndex("roll_call_events_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

export const seatMarks = pgView("seat_marks").as((qb) =>
  qb
    .select()
    .from(rollCallEventsBothSubjects)
    .where(eq(rollCallEventsBothSubjects.subjectKind, "seat")),
);

export const crewMarks = pgView("crew_marks").as((qb) =>
  qb
    .select()
    .from(rollCallEventsBothSubjects)
    .where(eq(rollCallEventsBothSubjects.subjectKind, "crew")),
);

/**
 * One line a shop confirms before a boat leaves, in its own order
 * (ADR 20260824-pre-departure-safety-check). The shop's free text: DiveDay authors only the
 * starting oxygen line. Ties in `sortOrder` resolve on `createdAt`.
 */
export const preDepartureChecklistItems = pgTable(
  "pre_departure_checklist_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    label: text("label").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    /** Soft delete (ADR 20260820-every-delete-is-soft), so events naming it keep reading. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("pre_departure_checklist_items_shop_order_idx")
      .on(table.shopId, table.sortOrder, table.createdAt)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex("pre_departure_checklist_items_shop_label_unique")
      .on(table.shopId, table.label)
      .where(sql`${table.deletedAt} is null`),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    uniqueIndex("pre_departure_checklist_items_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * A re-tap retracts, so a mis-tap leaves a correction in the trail.
 */
export const preDepartureCheckStatus = pgEnum("pre_departure_check_status", ["checked", "cleared"]);

/**
 * Append-only, one row per tap; informs, never gates (H-20261025-shop-authored-pre-departure).
 * The newest event per `checklistItemId` is the answer; absence is "not yet checked", said
 * explicitly.
 */
export const preDepartureCheckEvents = pgTable(
  "pre_departure_check_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    checklistItemId: uuid("checklist_item_id").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    status: preDepartureCheckStatus("status").notNull(),
    /** Rides the roll-call offline queue. */
    source: rollCallSource("source").notNull().default("live"),
    /** Idempotency key. */
    clientEventId: uuid("client_event_id"),
    note: text("note"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    /** Final tiebreak: the export hashes this trail and `occurred_at` ties under a frozen clock. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    index("pre_departure_check_events_shop_trip_item_occurred_idx").on(
      table.shopId,
      table.tripId,
      table.checklistItemId,
      table.occurredAt,
    ),
    uniqueIndex("pre_departure_check_events_shop_client_event_unique").on(
      table.shopId,
      table.clientEventId,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.checklistItemId, preDepartureChecklistItems, {
      onDelete: "cascade",
    }),
  ],
);

/**
 * **A deck count**: heads the captain counted at one checkpoint, crew included. Informs, never
 * gates; the per-person roll call stays the head count (ADR 20260804-crew-roll-call-is-per-person).
 * Append-only; the newest row per (trip, checkpoint) is the count.
 */
export const rollCallDeckCounts = pgTable(
  "roll_call_deck_counts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    /** Validated against the trip's planned dives. */
    checkpoint: text("checkpoint").$type<RollCallCheckpoint>().notNull(),
    counted: integer("counted").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    /** Final tiebreak: `recorded_at` ties under a frozen clock. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    index("roll_call_deck_counts_shop_trip_checkpoint_idx").on(
      table.shopId,
      table.tripId,
      table.checkpoint,
      table.seq,
    ),
    check("roll_call_deck_counts_counted_range", sql`${table.counted} between 0 and 999`),
    checkpointKnown("roll_call_deck_counts_checkpoint_known", table.checkpoint),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

export const diveParticipation = pgEnum("dive_participation", DIVE_PARTICIPATIONS);

/**
 * **A dive participation note** (glossary): one diver dived, sat out, or unknown for one dive.
 * Apart from roll call: never inferred from it, and nothing counts heads, clears a seat or says
 * when anyone may fly from it. Append-only; no row is `unknown`.
 */
export const diveParticipationNotes = pgTable(
  "dive_participation_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    bookingId: uuid("booking_id").notNull(),
    diveNumber: integer("dive_number").notNull(),
    participation: diveParticipation("participation").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    /** Final tiebreak: `recorded_at` ties under a frozen clock. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    seatOnItsTrip(table.shopId, table.tripId, table.bookingId, bookings),
    index("dive_participation_notes_shop_trip_idx").on(
      table.shopId,
      table.tripId,
      table.bookingId,
      table.diveNumber,
      table.seq,
    ),
    index("dive_participation_notes_booking_idx").on(table.bookingId),
    index("dive_participation_notes_recorded_by_person_id_idx").on(table.recordedByPersonId),
    check("dive_participation_notes_dive_number_positive", sql`${table.diveNumber} >= 1`),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

/**
 * **A snag** (glossary): a problem written against one checklist line on one boat, carried to its
 * next departures until fixed. Its own table, as check events are append-only and hashed. Informs,
 * never gates (ADR 20260824-pre-departure-safety-check). A fixed snag is never reopened.
 */
export const boatSnags = pgTable(
  "boat_snags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    boatId: uuid("boat_id").notNull(),
    checklistItemId: uuid("checklist_item_id").notNull(),
    notedOnTripId: uuid("noted_on_trip_id").notNull(),
    note: text("note").notNull(),
    notedByPersonId: uuid("noted_by_person_id").notNull(),
    notedAt: timestamp("noted_at", { withTimezone: true }).notNull(),
    stillThereOnTripId: uuid("still_there_on_trip_id"),
    stillThereByPersonId: uuid("still_there_by_person_id"),
    stillThereAt: timestamp("still_there_at", { withTimezone: true }),
    fixedOnTripId: uuid("fixed_on_trip_id"),
    fixedByPersonId: uuid("fixed_by_person_id"),
    fixedAt: timestamp("fixed_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("boat_snags_shop_boat_open_idx")
      .on(table.shopId, table.boatId, table.notedAt)
      .where(sql`${table.fixedAt} is null`),
    index("boat_snags_noted_on_trip_idx").on(table.shopId, table.notedOnTripId),
    // Person first (`people-fk-indexes.test.ts`).
    index("boat_snags_noted_by_person_id_idx").on(table.notedByPersonId),
    index("boat_snags_still_there_by_person_id_idx").on(table.stillThereByPersonId),
    index("boat_snags_fixed_by_person_id_idx").on(table.fixedByPersonId),
    check(
      "boat_snags_note_length",
      sql`char_length(${table.note}) between 1 and ${sql.raw(String(SNAG_NOTE_MAX))}`,
    ),
    check(
      "boat_snags_fixed_whole",
      sql`(${table.fixedAt} is null) = (${table.fixedByPersonId} is null)`,
    ),
    check(
      "boat_snags_still_there_whole",
      sql`(${table.stillThereAt} is null) = (${table.stillThereByPersonId} is null)`,
    ),
    sameShopKey(table.shopId, table.notedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.stillThereOnTripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.stillThereByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.fixedOnTripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.fixedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.notedOnTripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.boatId, boats),
    sameShopKey(table.shopId, table.checklistItemId, preDepartureChecklistItems),
  ],
);

/**
 * `cleared` is the counter's undo. No `boarded`: arrival is the desk's, boarding the rail's, kept
 * apart so an unattended queue cannot promote one into the other
 * (ADR 20260907-the-counter-survives-offline).
 */
export const arrivalStatus = pgEnum("arrival_status", ["arrived", "cleared"]);

/**
 * **One tap at the counter**; append-only, the newest row per booking is the answer. Why:
 * `docs/engineering/code-notes/db-schema-dive-day.md`, "bookingArrivalEvents".
 */
export const bookingArrivalEvents = pgTable(
  "booking_arrival_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    bookingId: uuid("booking_id").notNull(),
    /** The staffer at the desk. */
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    status: arrivalStatus("status").notNull(),
    /** Rides the roll-call offline queue. */
    source: rollCallSource("source").notNull().default("live"),
    /** Live taps leave this null. */
    clientEventId: uuid("client_event_id"),
    /**
     * When the device's copy was saved, for an offline tap; the staleness bound is checked against it.
     */
    offlineSnapshotSavedAt: timestamp("offline_snapshot_saved_at", { withTimezone: true }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    /** Final tiebreak: this trail is replayed in order, and `occurred_at` ties under a frozen clock. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    index("booking_arrival_events_shop_trip_booking_occurred_idx").on(
      table.shopId,
      table.tripId,
      table.bookingId,
      table.occurredAt,
    ),
    uniqueIndex("booking_arrival_events_shop_client_event_unique").on(
      table.shopId,
      table.clientEventId,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

/**
 * Buddy teams, so roll call can say a teammate is missing (ADR 20260804-buddy-teams). Why:
 * `docs/engineering/code-notes/db-schema-dive-day.md`, "buddyTeamMembers".
 */
export const buddyTeamMembers = pgTable(
  "buddy_team_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    /** Writer-generated; no parent row. */
    pairId: uuid("pair_id").notNull(),
    /**
     * Exactly one of this and `crewPersonId` is set (ADR 20260804-buddy-teams).
     */
    bookingId: uuid("booking_id"),
    /**
     * The divemaster leading the group; not unique, as one DM leads several teams.
     */
    crewPersonId: uuid("crew_person_id"),
    /** A pairing is never anonymous. */
    pairedByPersonId: uuid("paired_by_person_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    seatOnItsTrip(table.shopId, table.tripId, table.bookingId, bookings),
    // A diver is in at most one team per departure, enforced under concurrency.
    uniqueIndex("buddy_team_members_booking_unique").on(table.bookingId),
    index("buddy_team_members_shop_trip_idx").on(table.shopId, table.tripId),
    index("buddy_team_members_pair_idx").on(table.pairId),
    check(
      "buddy_team_members_one_subject",
      sql`(${table.bookingId} is not null) <> (${table.crewPersonId} is not null)`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.crewPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.pairedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

export const buddyTeamEventAction = pgEnum("buddy_team_event_action", [
  "formed",
  "dissolved",
  "member_added",
  "member_removed",
]);
export type BuddyTeamEventAction = (typeof buddyTeamEventAction.enumValues)[number];

/**
 * The append-only trail behind buddy teams (ADR 20260804-buddy-teams): membership rows are deleted
 * on dissolve, so `member_names` is denormalised to outlive them. Never pruned: it is safety
 * evidence like `roll_call_events`.
 */
export const buddyTeamEvents = pgTable(
  "buddy_team_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    /** Teams are a grouping, not an entity. */
    pairId: uuid("pair_id").notNull(),
    action: buddyTeamEventAction("action").notNull(),
    /** As they stood at this moment, in display order. */
    memberNames: jsonOf("member_names", textList).notNull().default([]),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    /**
     * The recorder attested everyone is 18 or over where nothing on file said so.
     */
    adultsConfirmed: boolean("adults_confirmed").notNull().default(false),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    index("buddy_team_events_shop_trip_idx").on(table.shopId, table.tripId, table.occurredAt),
    index("buddy_team_events_pair_idx").on(table.pairId),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

/**
 * One diver's blow-out message. `pending` is resumable; `sending` is a claim, so a concurrent call
 * double-sends nobody; `queued` belongs to the retry queue and is never re-sent
 * (ADR 20260804-blowout-cascade).
 */
export const blowoutMessageStatus = pgEnum("blowout_message_status", [
  "pending",
  "sending",
  "sent",
  "queued",
  "failed",
  "no_email",
]);

/**
 * What the diver is told: `weather` is the blow-out; `run_ended` ends a repeating trip's dates
 * through the same cascade without blaming weather (ADR 20260810-open-ended-recurring-trips).
 */
export const blowoutCause = pgEnum("trip_blowout_cause", ["weather", "run_ended"]);

export type BlowoutCause = (typeof blowoutCause.enumValues)[number];

/**
 * A shop-called weather cancellation and its cascade. One per trip ever: calling again resumes.
 */
export const tripBlowouts = pgTable(
  "trip_blowouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    /** The go/no-go is a named act. */
    calledByPersonId: uuid("called_by_person_id").notNull(),
    calledAt: timestamp("called_at", { withTimezone: true }).notNull(),
    /** See `blowoutCause`. */
    cause: blowoutCause("cause").notNull().default("weather"),
    /** Retained so a resume cannot offer a reinstated sister. */
    sameCallTripIds: uuid("same_call_trip_ids").array().notNull().default(sql`'{}'::uuid[]`),
    /** Recorded once; offers per diver stay on the cascade rows. */
    preferredAlternativeTripIds: uuid("preferred_alternative_trip_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("trip_blowouts_trip_unique").on(table.tripId),
    uniqueIndex("trip_blowouts_shop_id_id_unique").on(table.shopId, table.id),
    check(
      "trip_blowouts_preferred_alternatives_cap",
      sql`cardinality(${table.preferredAlternativeTripIds}) <= 3`,
    ),
    index("trip_blowouts_shop_called_idx").on(table.shopId, table.calledAt),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.calledByPersonId, peopleWithRemoved),
  ],
);

/**
 * One booked diver in a blow-out cascade, snapshotted at call time; `offered_trip_ids` is what
 * their message carried.
 */
export const tripBlowoutDivers = pgTable(
  "trip_blowout_divers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    blowoutId: uuid("blowout_id").notNull(),
    bookingId: uuid("booking_id").notNull(),
    personId: uuid("person_id").notNull(),
    messageStatus: blowoutMessageStatus("message_status").notNull().default("pending"),
    /** Null while pending, queued, failed or no_email. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    /** WhatsApp, else SMS. */
    textedAt: timestamp("texted_at", { withTimezone: true }),
    offeredTripIds: jsonOf("offered_trip_ids", textList).notNull().default([]),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // The send loop's resume key: a seat is told once per blow-out (ADR 20260804-blowout-cascade).
    uniqueIndex("trip_blowout_divers_blowout_booking_unique").on(table.blowoutId, table.bookingId),
    index("trip_blowout_divers_booking_idx").on(table.bookingId),
    index("trip_blowout_divers_person_idx").on(table.personId),
    uniqueIndex("trip_blowout_divers_shop_id_id_unique").on(table.shopId, table.id),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.blowoutId, tripBlowouts, { onDelete: "cascade" }),
  ],
);

/** Staff follow-up history; corrections append. */
export const disruptionRecoveryEvents = pgTable(
  "disruption_recovery_events",
  {
    id: uuid("id").primaryKey(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    blowoutDiverId: uuid("blowout_diver_id")
      .notNull()
      .references(() => tripBlowoutDivers.id, { onDelete: "cascade" }),
    actorPersonId: uuid("actor_person_id").notNull(),
    outcome: text("outcome").$type<RecoveryOutcome>().notNull(),
    replacementBookingId: uuid("replacement_booking_id").references(() => bookings.id),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    foreignKey({
      name: "disruption_recovery_events_scoped_diver_fk",
      columns: [table.shopId, table.blowoutDiverId],
      foreignColumns: [tripBlowoutDivers.shopId, tripBlowoutDivers.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "disruption_recovery_events_scoped_replacement_fk",
      columns: [table.shopId, table.replacementBookingId],
      foreignColumns: [bookings.shopId, bookings.id],
    }),
    index("disruption_recovery_events_diver_seq_idx").on(
      table.shopId,
      table.blowoutDiverId,
      table.seq,
    ),
    check(
      "disruption_recovery_events_outcome",
      sql`${table.outcome} in ('pending', 'contacted', 'declined', 'rebooked')`,
    ),
    check(
      "disruption_recovery_events_link",
      sql`(${table.outcome} = 'rebooked') = (${table.replacementBookingId} is not null)`,
    ),
    sameShopKey(table.shopId, table.actorPersonId, peopleWithRemoved),
  ],
);

export type BlowoutMessageStatus = (typeof blowoutMessageStatus.enumValues)[number];
