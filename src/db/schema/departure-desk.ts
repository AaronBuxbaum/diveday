import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { MESSAGE_CHANNELS } from "@/lib/messages/channels";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { tripsWithDeleted } from "./trips";

/**
 * Resolved states are pruned after `RETENTION_DAYS.lost_items`.
 */
export const lostItemStatus = pgEnum("lost_item_status", ["open", "returned", "discarded"]);

export const lostItemToldChannel = pgEnum("lost_item_told_channel", MESSAGE_CHANNELS);

/**
 * **Something left aboard**, maybe tied to a seat. `booking_id` and `person_id` travel together;
 * erasure deletes the row, as its description is about the person's belongings.
 */
export const lostItems = pgTable(
  "lost_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    bookingId: uuid("booking_id"),
    personId: uuid("person_id"),
    description: text("description").notNull(),
    status: lostItemStatus("status").notNull().default("open"),
    recordedByPersonId: uuid("recorded_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedByPersonId: uuid("resolved_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    /** Null until somebody taps Tell. */
    toldAt: timestamp("told_at", { withTimezone: true }),
    toldChannel: lostItemToldChannel("told_channel"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    index("lost_items_shop_status_idx").on(table.shopId, table.status, table.createdAt),
    index("lost_items_shop_trip_idx").on(table.shopId, table.tripId),
    // Erasure deletes by `(shop_id, person_id)`.
    index("lost_items_shop_person_idx")
      .on(table.shopId, table.personId)
      .where(sql`${table.personId} is not null`),
    check(
      "lost_items_description_length",
      sql`length(trim(${table.description})) between 1 and 120`,
    ),
    check(
      "lost_items_resolved_matches_status",
      sql`(${table.status} = 'open') = (${table.resolvedAt} is null)`,
    ),
    check(
      "lost_items_seat_and_person_together",
      sql`(${table.bookingId} is null) = (${table.personId} is null)`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.resolvedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

/**
 * **A note to everyone on a departure**, written once the held send leaves; an Undo writes nothing.
 * The body is checked first (`departureNoteProblem`).
 */
export const departureNotes = pgTable(
  "departure_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    body: text("body").notNull(),
    sentByPersonId: uuid("sent_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    /** And how many a provider accepted. */
    recipients: integer("recipients").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    sentAt: appNowTimestamp("sent_at").notNull(),
  },
  (table) => [
    index("departure_notes_shop_trip_idx").on(table.shopId, table.tripId, table.sentAt),
    check("departure_notes_body_length", sql`length(trim(${table.body})) between 1 and 500`),
    sameShopKey(table.shopId, table.sentByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
  ],
);

/**
 * `conflict` keeps an observation open and counted until sorted out; `dismissed` is a staffer's no.
 */
export const boardingObservationState = pgEnum("boarding_observation_state", [
  "pending",
  "applied",
  "conflict",
  "dismissed",
]);

/**
 * **"They're here": a released diver seen at the dock**. Intake writes the row; the seat is
 * allocated later under the departure lock (`settleBoardingObservations`). While open the seat
 * counts as held, so it cannot be sold over them. `trip_id` and `booking_id` have **no FK on
 * purpose**: `FOR KEY SHARE` would wait behind the schedule's `FOR UPDATE`. `client_key` makes
 * intake idempotent.
 */
export const boardingObservations = pgTable(
  "boarding_observations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    bookingId: uuid("booking_id").notNull(),
    clientKey: text("client_key").notNull(),
    recordedByPersonId: uuid("recorded_by_person_id").notNull(),
    observedAt: appNowTimestamp("observed_at").notNull(),
    state: boardingObservationState("state").notNull().default("pending"),
    /** While `conflict`; a code, never a sentence. */
    conflictCode: text("conflict_code"),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    dismissedByPersonId: uuid("dismissed_by_person_id"),
  },
  (table) => [
    uniqueIndex("boarding_observations_client_key_unique").on(table.shopId, table.clientKey),
    // One open observation per seat; a second tap joins the first.
    uniqueIndex("boarding_observations_open_seat_unique")
      .on(table.bookingId)
      .where(sql`${table.state} in ('pending', 'conflict')`),
    index("boarding_observations_open_trip_idx")
      .on(table.shopId, table.tripId)
      .where(sql`${table.state} in ('pending', 'conflict')`),
    check(
      "boarding_observations_client_key_length",
      sql`length(${table.clientKey}) between 8 and 100`,
    ),
    check(
      "boarding_observations_conflict_has_code",
      sql`(${table.state} = 'conflict') = (${table.conflictCode} is not null)`,
    ),
    check(
      "boarding_observations_settled_unless_pending",
      sql`(${table.state} = 'pending') = (${table.settledAt} is null)`,
    ),
    check(
      "boarding_observations_dismissed_by",
      sql`(${table.state} = 'dismissed') = (${table.dismissedByPersonId} is not null)`,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.dismissedByPersonId, peopleWithRemoved),
  ],
);

export type BoardingObservation = typeof boardingObservations.$inferSelect;
export type BoardingObservationState = (typeof boardingObservationState.enumValues)[number];
export type LostItem = typeof lostItems.$inferSelect;
export type LostItemStatus = (typeof lostItemStatus.enumValues)[number];
export type DepartureNote = typeof departureNotes.$inferSelect;
