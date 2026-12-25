import { isNull, sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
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
import { WETSUIT_THICKNESS_MM } from "@/lib/gear/gear";
import { DIVE_MODES } from "@/lib/sites/diver-planning";
import { PLAN_CHANGE_REASONS } from "@/lib/trips/plan-change";
import { TRIP_DEFAULT_FIELDS } from "@/lib/trips/trip-defaults";
import { boats, tripLenses } from "./boats";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { courses } from "./courses";
import { diveSites } from "./dive-sites";
import { jsonOf, textList } from "./json";
import { requirementColumns } from "./requirement";

export const tripStatus = pgEnum("trip_status", ["scheduled", "cancelled"]);

export const diveMode = pgEnum("dive_mode", DIVE_MODES);

/**
 * Only weekly: a weekday set plus a week interval already says daily and every-N-weeks
 * (20260719-recurring-trip-series, 20260810-open-ended-recurring-trips).
 */
export const tripRecurrenceFrequency = pgEnum("trip_recurrence_frequency", ["weekly"]);

/**
 * The template and cadence behind repeating trips. Each instance is an independent `trips` row,
 * materialized `SERIES_HORIZON_DAYS` ahead; nothing reads a trip's details through the series
 * (ADR 20260810-open-ended-recurring-trips).
 */
export const tripSeries = pgTable(
  "trip_series",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    title: text("title").notNull(),
    frequency: tripRecurrenceFrequency("frequency").notNull().default("weekly"),
    /** Weeks between firing weeks. */
    intervalWeeks: integer("interval_weeks").notNull().default(1),
    /**
     * Weekdays as the `src/lib/trips/recurrence.ts` bitmask: bit 0 Sunday … bit 6 Saturday.
     */
    weekdayMask: integer("weekday_mask").notNull().default(0),
    /**
     * The shop-local date the cadence's weeks are counted from: the phase, stored because the
     * earliest instance can be moved or deleted. Empty string is a sentinel, refused like a zero mask.
     */
    anchorDate: text("anchor_date").notNull().default(""),
    /**
     * The last shop-local date the series may fire on; null keeps going.
     */
    endsOn: text("ends_on"),
    /**
     * Instances materialized so far, shown as "N dates on the board"; never a target.
     */
    occurrenceCount: integer("occurrence_count").notNull(),
    /**
     * When the nightly horizon pass last considered this run, written on every attempt: least
     * recently rolled first makes the pass a round robin (`rollAllSeriesForward`).
     */
    lastRolledAt: timestamp("last_rolled_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("trip_series_shop_idx").on(table.shopId),
    index("trip_series_roll_queue_idx").on(table.lastRolledAt),
    uniqueIndex("trip_series_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * Dates the series must never put back on the board: a deleted instance leaves a row here,
 * or the next roll would re-create it. Keyed by the cadence date, not the instant, so a date
 * moved before being deleted still closes its slot.
 */
export const tripSeriesSkips = pgTable(
  "trip_series_skips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    seriesId: uuid("series_id").notNull(),
    /** Shop-local `YYYY-MM-DD`. */
    occurrenceDate: text("occurrence_date").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("trip_series_skips_slot_idx").on(table.seriesId, table.occurrenceDate),
    index("trip_series_skips_shop_idx").on(table.shopId),
    sameShopKey(table.shopId, table.seriesId, tripSeries),
  ],
);

export const tripsWithDeleted = pgTable(
  "trips",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * The series this trip was materialized from; provenance, never a live link.
     */
    seriesId: uuid("series_id"),
    /**
     * The shop-local cadence slot, set with `series_id` and never after, so a roll stays
     * idempotent when staff move the departure to another day.
     */
    seriesOccurrenceDate: text("series_occurrence_date"),
    /**
     * The shop's own word for this kind of day (ADR 20260904-reef-all-the-way-down). Null renders
     * nothing.
     */
    lensId: uuid("lens_id").references(() => tripLenses.id, { onDelete: "set null" }),
    courseId: uuid("course_id"),
    title: text("title").notNull(),
    description: text("description"),
    /**
     * Where this departure meets, as free text and never geocoded. Both null means the shop; a label
     * without an address is legitimate.
     */
    meetingPointLabel: text("meeting_point_label"),
    meetingPointAddress: text("meeting_point_address"),
    /** Optional shop-authored arrival guidance for the public card and `/ready`. */
    arrivalLandmark: text("arrival_landmark"),
    arrivalParkingNote: text("arrival_parking_note"),
    arrivalTransitNote: text("arrival_transit_note"),
    arrivalLookFor: text("arrival_look_for"),
    arrivalFirstInteraction: text("arrival_first_interaction"),
    /** A first-party stored photo or bundled illustration; never a raw remote URL. */
    arrivalPhotoUrl: text("arrival_photo_url"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    /**
     * **Passenger places**, all participant types, excluding crew (ADR 20261007-participant-types).
     */
    capacity: integer("capacity").notNull(),
    /**
     * **How many of those people may dive**; null is no separate limit. A value at or above
     * `capacity` binds nothing (`diverSeatLimit`), so a capacity cut is never refused by it.
     */
    diverCapacity: integer("diver_capacity"),
    /**
     * **Today's wetsuit, in millimetres.** Null proposes no wetsuit; it proposes, never gates.
     */
    wetsuitThicknessMm: integer("wetsuit_thickness_mm"),
    /** Drives the after-dive roll-call checkpoints. */
    plannedDives: integer("planned_dives").notNull().default(2),
    /**
     * **This departure's dives went past no-decompression limits** (H-20260916-may-diveday-assert-about).
     * `flySafeFrom` then answers nothing and the recap says nothing about flying; it changes no gate
     * (H-20261017-decompression-departure-reminds-crew).
     */
    exceedsNoDecoLimits: boolean("exceeds_no_deco_limits").notNull().default(false),
    /** Per diver; null means unpriced. */
    priceCents: integer("price_cents"),
    /** Fields copied from shop settings and not subsequently changed. */
    shopDefaultFields: jsonOf("shop_default_fields", z.array(z.enum(TRIP_DEFAULT_FIELDS)))
      .notNull()
      .default([]),
    /** Null: this seat type is not sold here; zero is a free seat. */
    snorkelerPriceCents: integer("snorkeler_price_cents"),
    riderPriceCents: integer("rider_price_cents"),
    /**
     * Per-diver deposit in minor units; null charges the full fare, and a value at or above it is
     * no deposit (H-20260724-payment-deposit-cancellation-refund).
     */
    depositCents: integer("deposit_cents"),
    /**
     * Free-cancellation window in hours before departure, declarative only; null states none
     * (H-20260724-payment-deposit-cancellation-refund).
     */
    cancellationWindowHours: integer("cancellation_window_hours"),
    /**
     * A published minimum head count and how many hours before departure the call is made; the
     * sweep cancels a short departure then. Both null means the boat goes with whoever booked; a
     * null window beside a minimum reads as the default window.
     */
    minimumBookings: integer("minimum_bookings"),
    minimumDecisionHours: integer("minimum_decision_hours"),
    status: tripStatus("status").notNull().default("scheduled"),
    /** Set exactly while cancelled. */
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    /** Bookings pause for a final weather call; the trip stays visible. */
    conditionsHold: boolean("conditions_hold").notNull().default(false),
    isPrivate: boolean("is_private").notNull().default(false),
    /**
     * Only then does the day-of form ask for a lunch preference.
     */
    lunchAboard: boolean("lunch_aboard").notNull().default(false),
    /**
     * **This departure is meant to run without an in-water guide, and the shop
     * says so.**
     *
     * Why, at length: `docs/engineering/code-notes/db-schema-trips.md`, "selfGuided".
     */
    selfGuided: boolean("self_guided").notNull().default(false),
    diveMode: diveMode("dive_mode").notNull().default("boat"),
    boatId: uuid("boat_id").references(() => boats.id, { onDelete: "set null" }),
    conditionsSummary: text("conditions_summary"),
    /**
     * Celsius whatever `temperature_unit` says, as a float so 76°F round-trips exactly.
     */
    waterTemperatureC: doublePrecision("water_temperature_c"),
    /** Metres whatever `depth_unit` says; a float for the same round-trip reason. */
    visibilityMeters: doublePrecision("visibility_meters"),
    surfaceConditions: text("surface_conditions"),
    conditionsUpdatedAt: timestamp("conditions_updated_at", { withTimezone: true }),
    /**
     * A crew note on every diver's post-trip recap for this date.
     */
    recapShoutout: text("recap_shoutout"),
    /** Private to the course's assigned instructors and shop management. */
    courseTeachingNote: text("course_teaching_note"),
    courseTeachingNoteRevision: integer("course_teaching_note_revision").notNull().default(1),
    /** Kept for an id-based, stale-safe Undo. */
    courseTeachingNoteDeletedAt: timestamp("course_teaching_note_deleted_at", {
      withTimezone: true,
    }),
    courseTeachingNoteAt: timestamp("course_teaching_note_at", { withTimezone: true }),
    courseTeachingNoteByPersonId: uuid("course_teaching_note_by_person_id"),
    /** Staff pause on automatic recap delivery for this departure. */
    recapAutoSendPaused: boolean("recap_auto_send_paused").notNull().default(false),
    /** Overrides the default 4-hour countdown after scheduled return. */
    recapAutoSendAt: timestamp("recap_auto_send_at", { withTimezone: true }),
    /**
     * **How many times this departure has materially changed**: RFC 5545 `SEQUENCE` for both
     * calendar surfaces. Why: `docs/engineering/code-notes/db-schema-trips.md`, "revision".
     */
    revision: integer("revision").notNull().default(0),
    /** Material meeting changes advance this independently of the calendar revision. */
    offlineMeetingGeneration: integer("offline_meeting_generation").notNull().default(0),
    /**
     * **The start the booked divers last heard, while it differs from `starts_at`**; the
     * reschedule notice reads the previous time here, never from a form. Null: divers are current.
     */
    diversToldStartsAt: timestamp("divers_told_starts_at", { withTimezone: true }),
    /**
     * **Whether the meeting point moved since the divers were last told**; cleared with
     * `divers_told_starts_at`.
     */
    diversToldMeetingPoint: boolean("divers_told_meeting_point").notNull().default(false),
    backOnUntoldAt: timestamp("back_on_untold_at", { withTimezone: true }),
    /**
     * Soft delete of an empty departure (ADR 20260820-every-delete-is-soft); children stay attached
     * so restore is one write. Every board read goes through {@link liveTrips}.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * **A rehearsal, not a real sailing** (ADR 20261012-rehearsal-departures). Set at creation and
     * never after; nothing about it leaves the shop, and `rehearsal-coverage.test.ts` walks every
     * read that honours it.
     */
    isRehearsal: boolean("is_rehearsal").notNull().default(false),
    /**
     * **When the stale-roll-call alert went out**, claimed by a conditional update so it goes once
     * per departure.
     */
    rollCallAlertedAt: timestamp("roll_call_alerted_at", { withTimezone: true }),
    /**
     * **When the shore contact was told** (H-20261014-stale-roll-call-recipients), claimed apart so a
     * failed shore send is retried.
     */
    rollCallShoreAlertedAt: timestamp("roll_call_shore_alerted_at", { withTimezone: true }),
    /**
     * **When the owners' "How it went" email went out**, claimed once per departure; given back when
     * no owner was reached.
     */
    howItWentSentAt: timestamp("how_it_went_sent_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // Composite tenant key for rows that must prove trip and shop together.
    uniqueIndex("trips_shop_id_id_unique").on(table.shopId, table.id),
    index("trips_shop_starts_idx").on(table.shopId, table.startsAt),
    // A rehearsal is private too, so every public listing leaves it out by construction.
    check("trips_rehearsal_is_private", sql`not ${table.isRehearsal} or ${table.isPrivate}`),
    check(
      "trips_course_session_not_self_guided",
      sql`${table.courseId} is null or not ${table.selfGuided}`,
    ),
    index("trips_series_starts_idx").on(table.seriesId, table.startsAt),
    index("trips_course_starts_idx").on(table.courseId, table.startsAt),
    index("trips_boat_starts_idx").on(table.boatId, table.startsAt),
    // Partial: every listing read carries `deleted_at is null`.
    index("trips_shop_live_starts_idx")
      .on(table.shopId, table.startsAt)
      .where(sql`${table.deletedAt} is null`),
    // The daily cron's cross-shop window scans: `status` pinned, then a range on the time.
    index("trips_status_starts_idx").on(table.status, table.startsAt),
    index("trips_status_ends_idx").on(table.status, table.endsAt),
    // Leading-wildcard title search needs a trigram index.
    index("trips_title_trgm_idx").using("gin", sql`${table.title} gin_trgm_ops`),
    check("trips_capacity_range", sql`${table.capacity} between 1 and 60`),
    check(
      "trips_planned_dives_range",
      sql`${table.plannedDives} between 1 and 4 or (${table.courseId} is not null and ${table.plannedDives} = 5)`,
    ),
    // Deliberately not `minimum_bookings <= capacity`, so a capacity cut is never refused;
    // `effectiveMinimum` clamps on read.
    check(
      "trips_minimum_bookings_range",
      sql`${table.minimumBookings} is null or ${table.minimumBookings} between 1 and 60`,
    ),
    check(
      "trips_minimum_decision_hours_range",
      sql`${table.minimumDecisionHours} is null or ${table.minimumDecisionHours} between 1 and 336`,
    ),
    check("trips_price_nonnegative", sql`${table.priceCents} is null or ${table.priceCents} >= 0`),
    check(
      "trips_snorkeler_price_nonnegative",
      sql`${table.snorkelerPriceCents} is null or ${table.snorkelerPriceCents} >= 0`,
    ),
    check(
      "trips_wetsuit_thickness_mm_range",
      sql`${table.wetsuitThicknessMm} is null or ${table.wetsuitThicknessMm} between ${sql.raw(String(WETSUIT_THICKNESS_MM.min))} and ${sql.raw(String(WETSUIT_THICKNESS_MM.max))}`,
    ),
    check(
      "trips_rider_price_nonnegative",
      sql`${table.riderPriceCents} is null or ${table.riderPriceCents} >= 0`,
    ),
    check(
      "trips_diver_capacity_range",
      sql`${table.diverCapacity} is null or ${table.diverCapacity} between 1 and 60`,
    ),
    check(
      "trips_deposit_nonnegative",
      sql`${table.depositCents} is null or ${table.depositCents} >= 0`,
    ),
    check(
      "trips_cancellation_window_nonnegative",
      sql`${table.cancellationWindowHours} is null or ${table.cancellationWindowHours} >= 0`,
    ),
    check("trips_ends_after_starts", sql`${table.endsAt} > ${table.startsAt}`),
    check(
      "trips_cancelled_at_iff_cancelled",
      sql`(${table.status} = 'cancelled') = (${table.cancelledAt} is not null)`,
    ),
    sameShopKey(table.shopId, table.courseTeachingNoteByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.boatId, boats),
    sameShopKey(table.shopId, table.courseId, courses),
    sameShopKey(table.shopId, table.lensId, tripLenses),
    sameShopKey(table.shopId, table.seriesId, tripSeries),
  ],
);

export const trips = pgView("live_trips").as((qb) =>
  qb.select().from(tripsWithDeleted).where(isNull(tripsWithDeleted.deletedAt)),
);

export type TripRows = typeof trips | typeof tripsWithDeleted;

export const includingDeleted = (table: typeof tripsWithDeleted) => table;

/** A table, or a whole read, that leaves the staff screens and means rehearsals too (20261012-rehearsal-departures). */
export const includingRehearsals = <Read>(read: Read, _why: string): Read => read;

/** One real meeting window for a course or other multi-day session. */
export const tripScheduleDays = pgTable(
  "trip_schedule_days",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id, { onDelete: "cascade" }),
    dayNumber: integer("day_number").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("trip_schedule_days_trip_day_unique").on(table.tripId, table.dayNumber),
    index("trip_schedule_days_trip_starts_idx").on(table.tripId, table.startsAt),
    check("trip_schedule_days_ends_after_starts", sql`${table.endsAt} > ${table.startsAt}`),
  ],
);

/**
 * Optional ordered dives within a trip; a blank row is a useful published plan.
 */
export const tripDives = pgTable(
  "trip_dives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id),
    diveNumber: integer("dive_number").notNull(),
    title: text("title"),
    diveSiteId: uuid("dive_site_id").references(() => diveSites.id),
    description: text("description"),
    /**
     * **This leg's ride, in minutes**, from the dock or the previous dive's site; order matters
     * (ADR 20260815-per-leg-travel-minutes). Null falls back to the shop's `boat_ride_minutes`; `0`
     * is a real answer.
     */
    travelMinutes: integer("travel_minutes"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("trip_dives_trip_number_unique").on(table.tripId, table.diveNumber),
    index("trip_dives_dive_site_idx").on(table.diveSiteId),
    // Same bounds as `DOCK_DAY_LIMITS.boatRideMinutes`, so an import cannot write what the form refuses.
    check(
      "trip_dives_travel_minutes_range",
      sql`${table.travelMinutes} is null or (${table.travelMinutes} >= 0 and ${table.travelMinutes} <= 480)`,
    ),
  ],
);

/**
 * **Why the boat did not dive the plan**: codes, worded per reader (`planChangeReasonText`).
 * Never touches `trip_dives`: record the change, never overwrite the plan.
 */
export const planChangeReason = pgEnum("plan_change_reason", PLAN_CHANGE_REASONS);

export const executedDives = pgTable(
  "executed_dives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    diveNumber: integer("dive_number").notNull(),
    actualSiteId: uuid("actual_site_id"),
    enteredAt: timestamp("entered_at", { withTimezone: true }),
    exitedAt: timestamp("exited_at", { withTimezone: true }),
    maxDepthMeters: doublePrecision("max_depth_meters"),
    observedConditions: jsonOf(
      "observed_conditions",
      z
        .strictObject({ visibility: z.string().optional(), current: z.string().optional() })
        .nullable(),
    ).default(null),
    /** Explicit field-level omissions, e.g. `max_depth`, rather than fake zeroes. */
    notRecorded: jsonOf("not_recorded", textList).notNull().default([]),
    observedSpeciesSlug: text("observed_species_slug"),
    observedSpeciesEntries: jsonOf(
      "observed_species_entries",
      z.array(z.strictObject({ slug: z.string().nullable(), name: z.string().nullable() })),
    )
      .notNull()
      .default([]),
    /**
     * **Why the actual site is not the planned one**; never inferred, null is ordinary.
     */
    planChangeReason: planChangeReason("plan_change_reason"),
    /**
     * A note for the shop, never printed to a diver; at most 280 characters and only beside a reason.
     */
    planChangeNote: text("plan_change_note"),
    recordedByPersonId: uuid("recorded_by_person_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("executed_dives_recorded_by_person_id_idx").on(table.recordedByPersonId),
    uniqueIndex("executed_dives_trip_number_live_unique")
      .on(table.tripId, table.diveNumber)
      .where(sql`${table.deletedAt} is null`),
    index("executed_dives_shop_trip_idx").on(table.shopId, table.tripId, table.diveNumber),
    check("executed_dives_number_positive", sql`${table.diveNumber} >= 1`),
    check(
      "executed_dives_depth_nonnegative",
      sql`${table.maxDepthMeters} is null or ${table.maxDepthMeters} >= 0`,
    ),
    check(
      "executed_dives_exit_after_entry",
      sql`${table.enteredAt} is null or ${table.exitedAt} is null or ${table.exitedAt} > ${table.enteredAt}`,
    ),
    check(
      "executed_dives_plan_change_note_length",
      sql`${table.planChangeNote} is null or (length(trim(${table.planChangeNote})) between 1 and 280)`,
    ),
    check(
      "executed_dives_plan_change_note_needs_reason",
      sql`${table.planChangeNote} is null or ${table.planChangeReason} is not null`,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.actualSiteId, diveSites),
  ],
);

/** One explicit requirement set per trip; absence is not ready. */
export const tripRequirements = pgTable(
  "trip_requirements",
  {
    tripId: uuid("trip_id").primaryKey(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    requiresWaiver: boolean("requires_waiver").notNull().default(true),
    ...requirementColumns(),
    /**
     * The level is the Open Water default `insertTripInstance` writes, not a person's choice, so a
     * training mark may lower it where a site states one. The requirements form clears it.
     */
    minimumCertificationIsDefault: boolean("minimum_certification_is_default")
      .notNull()
      .default(false),
    requiresPayment: boolean("requires_payment").notNull().default(false),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("trip_requirements_shop_idx").on(table.shopId),
    check(
      "trip_requirements_default_level_is_open_water",
      sql`not ${table.minimumCertificationIsDefault} or ${table.minimumCertificationLevel} = 'open_water'`,
    ),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

export type Trip = typeof tripsWithDeleted.$inferSelect;

export type TripDive = typeof tripDives.$inferSelect;

export type ExecutedDive = typeof executedDives.$inferSelect;

export type TripRequirement = typeof tripRequirements.$inferSelect;
