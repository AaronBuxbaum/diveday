import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { DraftFields, FormDraftKind } from "@/lib/platform/form-drafts";
import { DESK_ONLY_CODES } from "@/lib/records/activity";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { diveSites } from "./dive-sites";
import { orders } from "./payments";
import { tripsWithDeleted } from "./trips";

/** The public fact that changed in a departure's plan ledger. */
export const tripChangeEventKind = pgEnum("trip_change_event_kind", [
  "meeting_point",
  "conditions",
  // The day's dive sites in order, said on the diver's page with who and when.
  "site_change",
]);

/** The broad source, never a staff member's private name. */
export const tripChangeEventSource = pgEnum("trip_change_event_source", ["shop", "crew"]);

/** Staff-only context attached to a diver or one specific booking. */
export const internalNotes = pgTable(
  "internal_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    bookingId: uuid("booking_id"),
    body: text("body").notNull(),
    createdByPersonId: uuid("created_by_person_id").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
    /**
     * Soft delete (ADR 20260820-every-delete-is-soft): Undo names the note by id, never its words.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
  },
  (table) => [
    index("internal_notes_shop_person_idx").on(table.shopId, table.personId, table.createdAt),
    index("internal_notes_booking_idx").on(table.bookingId, table.createdAt),
    check("internal_notes_body_not_blank", sql`length(trim(${table.body})) > 0`),
    sameShopKey(table.shopId, table.bookingId, bookings, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

/**
 * `DESK_ONLY_CODES` as a SQL list, so the database and the recorder hold one set.
 */
const deskOnlyCodeList = sql.raw(DESK_ONLY_CODES.map((code) => `'${code}'`).join(", "));

/**
 * Append-only account of operational work as codes and names: the staff trail and the desk lines.
 */
export const activityEvents = pgTable(
  "activity_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id"),
    bookingId: uuid("booking_id").references(() => bookings.id, { onDelete: "set null" }),
    /**
     * Null only for a line no account wrote (the system's, or a shore contact or bookkeeper stopping
     * mail; H-20261014-stale-roll-call-recipients); then `systemReason` says why.
     */
    actorPersonId: uuid("actor_person_id"),
    /**
     * **Why the system acted**, a `SYSTEM_REASONS` code, set exactly when there is no actor.
     */
    systemReason: text("system_reason"),
    /**
     * The person this line is **about** when neither the actor nor reachable through `booking_id`.
     * Read by `pagedDiverActivity` and redacted by `anonymizeDiver`, **both or neither**, so what a shop
     * can read about a person and what an erasure destroys stay one set.
     */
    subjectPersonId: uuid("subject_person_id"),
    /**
     * The staff order a line is about (`order_refunded`); an id, never an amount or a name.
     */
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    /**
     * **What happened**, as a code from `src/lib/records/activity.ts`, never a sentence. `text`, not an
     * enum: a TypeScript union and a test close the set (`isActivityCode`).
     */
    code: text("code").notNull(),
    /**
     * The **names** the sentence needs, as recorded at the time; erasure rewrites the row to
     * `ACTIVITY_REDACTED`.
     */
    params: jsonb("params").$type<Record<string, string>>().notNull().default({}),
    occurredAt: appNowTimestamp("occurred_at").notNull(),
    /**
     * Write order: `occurred_at` ties within a request and under a frozen clock, and the random `id`
     * orders nothing.
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("activity_events_subject_person_id_idx").on(table.subjectPersonId),
    index("activity_events_actor_person_id_idx").on(table.actorPersonId),
    // A person who did it or a system reason, never both; a desk-only line may have neither.
    check(
      "activity_events_actor_or_system_reason",
      sql`(${table.actorPersonId} is null) = (${table.systemReason} is not null) or (${table.systemReason} is null and ${table.code} in (${deskOnlyCodeList}))`,
    ),
    index("activity_events_shop_trip_seq_idx").on(table.shopId, table.tripId, table.seq),
    uniqueIndex("activity_events_shop_id_id_unique").on(table.shopId, table.id),
    index("activity_events_shop_trip_idx").on(table.shopId, table.tripId, table.occurredAt),
    index("activity_events_shop_subject_idx").on(
      table.shopId,
      table.subjectPersonId,
      table.occurredAt,
    ),
    index("activity_events_shop_occurred_idx").on(table.shopId, table.occurredAt, table.seq),
    check("activity_events_code_not_blank", sql`length(trim(${table.code})) > 0`),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.actorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.subjectPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.orderId, orders),
  ],
);

/**
 * Publicly safe, append-only facts about material changes to one departure: no contact data,
 * readiness, waiver or token.
 */
export const tripChangeEvents = pgTable(
  "trip_change_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    kind: tripChangeEventKind("kind").notNull(),
    source: tripChangeEventSource("source").notNull(),
    beforeValue: jsonb("before_value")
      .$type<Record<string, string | number | boolean | null> | null>()
      .default(null),
    afterValue: jsonb("after_value")
      .$type<Record<string, string | number | boolean | null>>()
      .notNull(),
    actorPersonId: uuid("actor_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    occurredAt: appNowTimestamp("occurred_at").notNull(),
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    // Person first (`people-fk-indexes.test.ts`).
    index("trip_change_events_actor_person_id_idx").on(table.actorPersonId),
    index("trip_change_events_shop_trip_idx").on(
      table.shopId,
      table.tripId,
      table.occurredAt,
      table.seq,
    ),
    sameShopKey(table.shopId, table.actorPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted, { onDelete: "cascade" }),
  ],
);

/**
 * **Where a departure is, in the crew's own word** (ADR 20260904-reef-all-the-way-down). Never
 * inferred from a clock and **never a position**; unset is absent, never "Unknown".
 */
export const tripStage = pgEnum("trip_stage", [
  "boarding",
  "underway",
  "surface",
  "heading_in",
  "home",
]);

/**
 * The stage ledger, append-only: the newest row wins. `dive_site_id` is snapshotted at write, so a
 * later plan edit cannot rewrite what a diver read; null is a real answer.
 */
export const tripStageEvents = pgTable(
  "trip_stage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    stage: tripStage("stage").notNull(),
    diveSiteId: uuid("dive_site_id").references(() => diveSites.id, { onDelete: "set null" }),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    /**
     * On a `home` tap only: how many people were not counted when Home was said.
     */
    notCounted: integer("not_counted"),
    /** Final tiebreak when taps share an instant. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    check(
      "trip_stage_events_not_counted_home_only",
      sql`${table.notCounted} is null or (${table.stage} = 'home' and ${table.notCounted} > 0)`,
    ),
    index("trip_stage_events_shop_trip_idx").on(
      table.shopId,
      table.tripId,
      table.recordedAt,
      table.seq,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.diveSiteId, diveSites),
  ],
);

export const diveNotMadeWord = pgEnum("dive_not_made_word", ["not_made", "undone"]);

/**
 * **A planned dive the crew recorded as not made**, append-only; an `undone` row corrects it. The
 * newest word per dive per meeting day stands. It closes only that dive's count items and is
 * **never a count**: no missing-diver alert reads it, and a count of the dive outranks it.
 */
export const diveNotMadeEvents = pgTable(
  "dive_not_made_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    /** 1-based, as its after-dive checkpoint numbers it. */
    diveNumber: integer("dive_number").notNull(),
    /**
     * 0-based meeting day (`rollCallDayOf`).
     */
    meetingDay: integer("meeting_day").notNull(),
    word: diveNotMadeWord("word").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    /** Final tiebreak when taps share an instant. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
  },
  (table) => [
    check("dive_not_made_events_dive_number_positive", sql`${table.diveNumber} >= 1`),
    check("dive_not_made_events_meeting_day_nonnegative", sql`${table.meetingDay} >= 0`),
    // Person first (`people-fk-indexes.test.ts`).
    index("dive_not_made_events_recorded_by_person_id_idx").on(table.recordedByPersonId),
    index("dive_not_made_events_shop_trip_idx").on(
      table.shopId,
      table.tripId,
      table.meetingDay,
      table.diveNumber,
      table.recordedAt,
      table.seq,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted, { onDelete: "cascade" }),
  ],
);

/**
 * A staff form's draft (ADR 20260906-before-you-ask), kept a day, one per person and form. `fields`
 * is the draftable subset only: never a payment detail or medical answer.
 */
export const formDrafts = pgTable(
  "form_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    form: text("form").$type<FormDraftKind>().notNull(),
    fields: jsonb("fields").$type<DraftFields>().notNull(),
    savedAt: appNowTimestamp("saved_at").notNull(),
  },
  (table) => [
    uniqueIndex("form_drafts_person_form_unique").on(table.shopId, table.personId, table.form),
    index("form_drafts_saved_at_idx").on(table.savedAt),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved, { onDelete: "cascade" }),
  ],
);

/**
 * **Where one person had read up to on one departure**: the catch-up strip is the desk lines after
 * it. No row means new to this boat, so the strip shows nothing. Pruned on `last_seen_at` like the
 * lines.
 */
export const tripReadMarks = pgTable(
  "trip_read_marks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    personId: uuid("person_id").notNull(),
    lastSeenSeq: bigint("last_seen_seq", { mode: "number" }).notNull().default(0),
    lastSeenAt: appNowTimestamp("last_seen_at").notNull(),
  },
  (table) => [
    uniqueIndex("trip_read_marks_trip_person_unique").on(table.tripId, table.personId),
    index("trip_read_marks_shop_seen_idx").on(table.shopId, table.lastSeenAt),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved, { onDelete: "cascade" }),
  ],
);

/** A staff member's first view and acknowledgements for a shop-local day. */
export const todayReadMarks = pgTable(
  "today_read_marks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull(),
    dayStart: timestamp("day_start", { withTimezone: true }).notNull(),
    lastSeenAt: appNowTimestamp("last_seen_at").notNull(),
  },
  (table) => [
    uniqueIndex("today_read_marks_shop_person_day_unique").on(
      table.shopId,
      table.personId,
      table.dayStart,
    ),
    index("today_read_marks_person_idx").on(table.personId),
    index("today_read_marks_seen_idx").on(table.lastSeenAt),
    uniqueIndex("today_read_marks_shop_id_id_unique").on(table.shopId, table.id),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved, { onDelete: "cascade" }),
  ],
);

/** Cascades when either the mark or the line is pruned. */
export const todayReadMarkEvents = pgTable(
  "today_read_mark_events",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    markId: uuid("mark_id")
      .notNull()
      .references(() => todayReadMarks.id, { onDelete: "cascade" }),
    eventId: uuid("event_id")
      .notNull()
      .references(() => activityEvents.id, { onDelete: "cascade" }),
  },
  (table) => [
    foreignKey({
      name: "today_read_mark_events_shop_mark_fk",
      columns: [table.shopId, table.markId],
      foreignColumns: [todayReadMarks.shopId, todayReadMarks.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "today_read_mark_events_shop_event_fk",
      columns: [table.shopId, table.eventId],
      foreignColumns: [activityEvents.shopId, activityEvents.id],
    }).onDelete("cascade"),
    uniqueIndex("today_read_mark_events_unique").on(table.markId, table.eventId),
    index("today_read_mark_events_shop_idx").on(table.shopId),
    index("today_read_mark_events_event_idx").on(table.eventId),
  ],
);
