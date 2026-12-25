import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";

/** `fun_dives` excludes course sessions (ADR 20260822-a-package-is-entitlements-not-money). */
export const divePackageScope = pgEnum("dive_package_scope", ["all", "fun_dives"]);

export type DivePackageScope = (typeof divePackageScope.enumValues)[number];

/**
 * **What a shop sells as "ten dives"**: the unit is a dive, never an amount
 * (ADR 20260822-a-package-is-entitlements-not-money).
 */
export const divePackages = pgTable(
  "dive_packages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    name: text("name").notNull(),
    diveCount: integer("dive_count").notNull(),
    /** In the shop's own currency's minor units, like every other price here. */
    priceCents: integer("price_cents").notNull(),
    /** Resolved against the departure at booking time. */
    scope: divePackageScope("scope").notNull().default("fun_dives"),
    /** Inclusive calendar end date; null means the package never lapses. */
    validUntil: date("valid_until"),
    /** Soft-deleted; the entitlements that reference it outlive it. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdByPersonId: uuid("created_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("dive_packages_shop_idx")
      .on(table.shopId, table.createdAt)
      .where(sql`${table.deletedAt} is null`),
    check("dive_packages_dive_count_positive", sql`${table.diveCount} > 0`),
    check("dive_packages_price_positive", sql`${table.priceCents} > 0`),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    uniqueIndex("dive_packages_shop_id_id_unique").on(table.shopId, table.id),
  ],
);
