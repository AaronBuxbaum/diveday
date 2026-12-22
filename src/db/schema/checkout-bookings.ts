import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bookings } from "./bookings";
import { sameShopKey } from "./columns";
import { shops } from "./core";
import { checkoutsOfEitherPurpose } from "./payments";

/** The bookings one checkout pays for — a party checkout covers several. */
export const checkoutBookingsOfEitherPurpose = pgTable(
  "booking_checkout_bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    checkoutId: uuid("checkout_id").notNull(),
    bookingId: uuid("booking_id").notNull(),
    /** Trip-fee share after package coverage. */
    tripCents: integer("trip_cents"),
    /** Allocated pass-through fee, excluded from revenue. */
    passThroughCents: integer("pass_through_cents").notNull().default(0),
    gearCents: integer("gear_cents").notNull().default(0),
    /** Allocated share of the checkout's Stripe-reported tax. */
    taxCents: integer("tax_cents").notNull().default(0),
    refundedToSeatCents: integer("refunded_to_seat_cents").notNull().default(0),
  },
  (table) => [
    uniqueIndex("booking_checkout_bookings_checkout_booking_unique").on(
      table.checkoutId,
      table.bookingId,
    ),
    index("booking_checkout_bookings_booking_idx").on(table.bookingId),
    check("booking_checkout_bookings_gear_cents_nonnegative", sql`${table.gearCents} >= 0`),
    check(
      "booking_checkout_bookings_pass_through_nonnegative",
      sql`${table.passThroughCents} >= 0`,
    ),
    check("booking_checkout_bookings_tax_cents_nonnegative", sql`${table.taxCents} >= 0`),
    check(
      "booking_checkout_bookings_refunded_to_seat_nonnegative",
      sql`${table.refundedToSeatCents} >= 0`,
    ),
    check(
      "booking_checkout_bookings_trip_cents_nonnegative",
      sql`${table.tripCents} is null or ${table.tripCents} >= 0`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.checkoutId, checkoutsOfEitherPurpose),
  ],
);
