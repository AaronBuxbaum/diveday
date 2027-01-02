import { sql } from "drizzle-orm";
import { check, foreignKey, integer, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { shops } from "./core";
import { tripsWithDeleted } from "./trips";

/**
 * Server-owned ordering for saved manifest snapshots. The row lock serializes
 * snapshots for one trip without changing the shop-wide erasure epoch; the
 * monotonically increasing revision lets a device reject a late older render.
 */
export const offlineManifestSnapshotRevisions = pgTable(
  "offline_manifest_snapshot_revisions",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
  },
  (table) => [
    primaryKey({
      name: "offline_manifest_snapshot_revisions_pk",
      columns: [table.shopId, table.tripId],
    }),
    foreignKey({
      name: "offline_manifest_snapshot_revisions_trip_shop_fk",
      columns: [table.shopId, table.tripId],
      foreignColumns: [tripsWithDeleted.shopId, tripsWithDeleted.id],
    }).onDelete("cascade"),
    check("offline_manifest_snapshot_revisions_positive", sql`${table.revision} > 0`),
  ],
);

export const manifestRevisions = pgTable(
  "manifest_revisions",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => tripsWithDeleted.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
  },
  (table) => [
    primaryKey({ name: "manifest_revisions_pk", columns: [table.shopId, table.tripId] }),
    foreignKey({
      name: "manifest_revisions_trip_shop_fk",
      columns: [table.shopId, table.tripId],
      foreignColumns: [tripsWithDeleted.shopId, tripsWithDeleted.id],
    }).onDelete("cascade"),
    check("manifest_revisions_positive", sql`${table.revision} > 0`),
  ],
);

/** A refused live review ID can never later create a mark, even after a retry. */
export const offlineReviewRefusals = pgTable(
  "offline_review_refusals",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    clientEventId: uuid("client_event_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "offline_review_refusals_pk",
      columns: [table.shopId, table.clientEventId],
    }),
  ],
);
