import { index, integer, pgEnum, pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { tripsWithDeleted } from "./trips";

/** A small, non-medical day-of request a diver can make from `/ready`. */
export const tripHelpRequestKind = pgEnum("trip_help_request_kind", [
  "carry_gear",
  "first_timer",
  "find_group",
]);

/** The visible hand-off state for a day-of request. */
export const tripHelpRequestStatus = pgEnum("trip_help_request_status", [
  "requested",
  "acknowledged",
  "handled",
  "withdrawn",
]);

/**
 * One small, non-medical request from a diver for this departure. It is a
 * single mutable hand-off rather than a notes stream: the staff queue needs
 * one thing to settle, and the diver needs one visible answer. Past trips keep
 * their rows for auditability, but readers only surface requests before the
 * departure has ended.
 */
export const tripHelpRequests = pgTable(
  "trip_help_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id, { onDelete: "cascade" }),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => bookings.id, { onDelete: "cascade" }),
    kind: tripHelpRequestKind("kind").notNull(),
    /** Monotonic form token; changes even when status/helper return to earlier values. */
    revision: integer("revision").notNull().default(0),
    status: tripHelpRequestStatus("status").notNull().default("requested"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    /** The crew member the desk spoke with and assigned to this request. */
    helperPersonId: uuid("helper_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    /** Staff member who recorded the latest hand-off or completion. */
    resolvedByPersonId: uuid("resolved_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    uniqueIndex("trip_help_requests_booking_unique").on(table.bookingId),
    index("trip_help_requests_shop_status_idx").on(table.shopId, table.status, table.createdAt),
    index("trip_help_requests_trip_idx").on(table.tripId, table.createdAt),
    index("trip_help_requests_helper_person_idx").on(table.helperPersonId),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.helperPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.resolvedByPersonId, peopleWithRemoved),
  ],
);
