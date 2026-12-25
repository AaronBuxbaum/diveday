import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { LAST_MINUTE_DISCOUNT_MAX, LAST_MINUTE_DISCOUNT_MIN } from "@/lib/money/last-minute-list";
import { PROMO_DISCOUNT_MAX, PROMO_DISCOUNT_MIN, PROMO_SCOPES } from "@/lib/money/promo-codes";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { tripsWithDeleted } from "./trips";

/** What a shop-wide promo code may be spent on; `all` is both. */
export const shopPromoScope = pgEnum("shop_promo_scope", PROMO_SCOPES);

/**
 * Where a deal is in its life. `pending` is inserted before either Stripe call,
 * so a crash mid-mint leaves evidence rather than nothing; `active` once Stripe
 * holds the coupon and promotion code; `failed` when the mint lost; `disabled`
 * when staff switched a shop-wide code off. A trip deal is never `disabled`.
 */
export const dealStatus = pgEnum("deal_status", ["pending", "active", "disabled", "failed"]);

/**
 * **A deal: one discount a shop mints on its own Stripe account** (ADR 20261103-a-deal-is-one-row):
 * a shop-wide code (`trip_id` null) or a last-minute deal for one departure (`trip_id` set).
 * Stripe enforces expiry and caps; a redemption is a completed checkout carrying `deal_id`
 */
export const deals = pgTable(
  "deals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * The departure a last-minute deal was sent for; null for a shop-wide code. Tied to the
     * deal's own shop by `deals_shop_trip_fk`, so a deal cannot name another shop's departure.
     */
    tripId: uuid("trip_id"),
    /**
     * Normalized upper case (`normalizePromoCode`). Unique per shop across both kinds, as
     * Stripe holds it on one account.
     */
    code: text("code").notNull(),
    /** Staff's own note about what a shop-wide code is for; never shown to a diver. */
    description: text("description"),
    /** Percent off; exactly one of this and `discountAmountCents` is set (`deals_one_discount`). */
    discountPercent: integer("discount_percent"),
    /**
     * A fixed amount off, in minor units, taken once off the whole checkout and never below zero,
     * as Stripe's `amount_off` coupon stops at the session total (`discountOffCents`).
     */
    discountAmountCents: integer("discount_amount_cents"),
    /** What a shop-wide code may be spent on. A last-minute deal covers its own trip and reads `all`. */
    scope: shopPromoScope("scope").notNull().default("all"),
    status: dealStatus("status").notNull().default("pending"),
    /** Null means "live now". A last-minute deal is live from the moment it is sent. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    /** Null means no end date. A last-minute deal's is pinned to the departure at creation. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Null is unlimited; a last-minute deal holds the open seats it went out with, for the checkout's own cap. */
    maxRedemptions: integer("max_redemptions"),
    stripeCouponId: text("stripe_coupon_id"),
    stripePromotionCodeId: text("stripe_promotion_code_id"),
    /** How many last-minute-list entries a last-minute deal's email went to; 0 for a shop-wide code. */
    recipientCount: integer("recipient_count").notNull().default(0),
    createdByPersonId: uuid("created_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "deals_shop_trip_fk",
      columns: [table.shopId, table.tripId],
      foreignColumns: [tripsWithDeleted.shopId, tripsWithDeleted.id],
    }),
    index("deals_shop_created_idx").on(table.shopId, table.createdAt),
    index("deals_trip_created_idx")
      .on(table.tripId, table.createdAt)
      .where(sql`${table.tripId} is not null`),
    uniqueIndex("deals_shop_code_unique").on(table.shopId, table.code),
    check(
      "deals_discount_range",
      sql`${table.discountPercent} is null or (${table.tripId} is null and ${table.discountPercent} between ${sql.raw(String(PROMO_DISCOUNT_MIN))} and ${sql.raw(String(PROMO_DISCOUNT_MAX))}) or (${table.tripId} is not null and ${table.discountPercent} between ${sql.raw(String(LAST_MINUTE_DISCOUNT_MIN))} and ${sql.raw(String(LAST_MINUTE_DISCOUNT_MAX))})`,
    ),
    check(
      "deals_discount_amount_positive",
      sql`${table.discountAmountCents} is null or ${table.discountAmountCents} > 0`,
    ),
    check(
      "deals_one_discount",
      sql`(${table.discountPercent} is null) <> (${table.discountAmountCents} is null)`,
    ),
    check(
      "deals_max_redemptions_positive",
      sql`${table.maxRedemptions} is null or ${table.maxRedemptions} > 0`,
    ),
    check(
      "deals_window",
      sql`${table.startsAt} is null or ${table.expiresAt} is null or ${table.startsAt} < ${table.expiresAt}`,
    ),
    // A last-minute deal ends at its departure and is never switched off: the
    // shop stops it by switching the last-minute list off (the Features page).
    check(
      "deals_trip_shape",
      sql`${table.tripId} is null or (${table.expiresAt} is not null and ${table.maxRedemptions} is not null and ${table.startsAt} is null and ${table.status} <> 'disabled' and ${table.scope} = 'all' and ${table.description} is null)`,
    ),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    uniqueIndex("deals_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

export type Deal = typeof deals.$inferSelect;
export type DealStatus = (typeof dealStatus.enumValues)[number];
