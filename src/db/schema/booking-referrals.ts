import { index, pgTable, uuid } from "drizzle-orm/pg-core";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { shops } from "./core";

/**
 * **Which diver's link brought this seat** (ADR 20260908-one-hand, decision 6,
 * lever W: the buddy seat).
 *
 * Why, at length: `docs/engineering/code-notes/db-schema-bookings.md`, "bookingReferrals".
 */
export const bookingReferrals = pgTable(
  "booking_referrals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** The new seat. One row per booking: a seat arrives from one link. */
    bookingId: uuid("booking_id")
      .notNull()
      .unique()
      .references(() => bookings.id),
    /** The booking whose recap carried the link. Always this shop's. */
    referredByBookingId: uuid("referred_by_booking_id")
      .notNull()
      .references(() => bookings.id),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // The month's count on Reports.
    index("booking_referrals_shop_idx").on(table.shopId),
    index("booking_referrals_referrer_idx").on(table.referredByBookingId),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.referredByBookingId, bookings),
  ],
);

export type BookingReferral = typeof bookingReferrals.$inferSelect;
