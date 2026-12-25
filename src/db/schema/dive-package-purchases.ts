import { sql } from "drizzle-orm";
import { check, date, index, pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { divePackages } from "./dive-packages";
import { orders } from "./orders";

/**
 * **One prepaid dive not yet taken** (ADR 20260822-a-package-is-entitlements-not-money). Rows,
 * not a counter, so a cancellation unlinks exactly what it took and never credits an amount.
 */
export const divePackageEntitlements = pgTable(
  "dive_package_entitlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    packageId: uuid("package_id").notNull(),
    personId: uuid("person_id").notNull(),
    /** Shared by every entitlement from one purchase, so a whole package can be refunded. */
    orderId: uuid("order_id").notNull(),
    /** Null means unused; a two-tank departure consumes two rows. */
    bookingId: uuid("booking_id"),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /**
     * Stamped from the package's `validUntil` at purchase, so a later product edit cannot shorten
     * a package already bought. Null never lapses.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // The hot read: "how many dives does this diver have left?"
    index("dive_package_entitlements_person_idx")
      .on(table.shopId, table.personId)
      .where(sql`${table.consumedAt} is null`),
    index("dive_package_entitlements_order_idx").on(table.orderId),
    index("dive_package_entitlements_booking_idx").on(table.bookingId),
    // A consumed row carries both `bookingId` and `consumedAt`; an unused one neither.
    check(
      "dive_package_entitlements_consumption_paired",
      sql`(${table.bookingId} is null) = (${table.consumedAt} is null)`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.orderId, orders),
    sameShopKey(table.shopId, table.packageId, divePackages),
  ],
);

/**
 * **A dive package bought for someone else** (ADR 20260822-a-package-is-entitlements-not-money).
 * The buyer is the order's `person_id`; the dives go to `recipient_person_id` when paid.
 * `send_on` is the shop-local date the gift mail goes out; a refund before then sends none.
 */
export const packageGifts = pgTable(
  "package_gifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    orderId: uuid("order_id").notNull(),
    recipientPersonId: uuid("person_id").notNull(),
    sendOn: date("send_on").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("package_gifts_order_unique").on(table.orderId),
    // Person first, like every people FK (`people-fk-indexes.test.ts`).
    index("package_gifts_person_idx").on(table.recipientPersonId),
    // The shop tick's read: gifts still to send.
    index("package_gifts_unsent_idx").on(table.sendOn).where(sql`${table.sentAt} is null`),
    sameShopKey(table.shopId, table.recipientPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.orderId, orders),
  ],
);

export type PackageGift = typeof packageGifts.$inferSelect;
