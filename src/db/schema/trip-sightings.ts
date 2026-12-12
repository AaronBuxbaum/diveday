import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { diveSites } from "./dive-sites";

import { tripsWithDeleted } from "./trips";

/**
 * **What a crew actually saw at a site, tallied** — the living reef.
 *
 * Why, at length: `docs/engineering/code-notes/db-schema-trips.md`, "tripSightings".
 */
export const tripSightings = pgTable(
  "trip_sightings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id),
    diveSiteId: uuid("dive_site_id")
      .notNull()
      .references(() => diveSites.id),
    /** The site's name as it stood when the crew tapped, so a rename never rewrites the log. */
    diveSiteName: text("dive_site_name").notNull(),
    /** Catalog slug, or a namespaced identity for a custom sighting. */
    speciesSlug: text("species_slug").notNull(),
    /** Crew-written words, never added to the catalog or future preset chips. */
    customName: text("custom_name"),
    /** How many the crew tapped for. At least one — a row at zero is a delete. */
    count: integer("count").notNull().default(1),
    recordedByPersonId: uuid("recorded_by_person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    /** When the first tap landed; `updated_at` moves with every later one. */
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByPersonId: uuid("deleted_by_person_id").references(() => peopleWithRemoved.id),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    // The tally's identity: one live row per species per site per departure, so
    // a second tap lands on the first one's row rather than beside it.
    uniqueIndex("trip_sightings_trip_site_species_live_unique")
      .on(table.tripId, table.diveSiteId, table.speciesSlug)
      .where(sql`${table.deletedAt} is null`),
    // The crew's own read: this departure's tally, at a checkpoint.
    index("trip_sightings_shop_trip_idx").on(table.shopId, table.tripId),
    // The public read: one site's last month, newest first.
    index("trip_sightings_site_recorded_idx").on(table.diveSiteId, table.recordedAt),
    check("trip_sightings_count_positive", sql`${table.count} >= 1`),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.deletedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.diveSiteId, diveSites),
  ],
);

export type TripSighting = typeof tripSightings.$inferSelect;
