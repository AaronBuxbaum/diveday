import { sql } from "drizzle-orm";
import {
  boolean,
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
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";

/**
 * `waiver_document` and `recap_photo` are blobs erasure owes a delete for
 * (ADR 20260802-diver-data-erasure). **`certification_card` is unreachable**, kept because
 * Postgres cannot drop an enum value.
 */
export const mediaDeletionKind = pgEnum("media_deletion_kind", [
  "course_photo",
  "recap_photo",
  "certification_card",
  "waiver_document",
  "dive_site_photo",
  "shop_logo",
  "arrival_photo",
  "shop_hero",
  "staff_profile",
  "boat_photo",
  /**
   * A prior system's receipt, queued only by diver erasure: it renders the buyer's name.
   */
  "payment_receipt",
]);

export const mediaDeletionStatus = pgEnum("media_deletion_status", [
  "pending",
  "succeeded",
  "failed",
]);

/** Tracked even if its PUT has an uncertain outcome. */
export const privatePersonPhotoUploads = pgTable(
  "private_person_photo_uploads",
  {
    url: text("url").primaryKey(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    state: text("state", { enum: ["staged", "active", "retired"] }).notNull(),
    putFinished: boolean("put_finished").notNull().default(false),
    cleanAfterPut: boolean("clean_after_put").notNull().default(false),
    createdAt: appNowTimestamp("created_at").notNull(),
    lastCleanupAt: timestamp("last_cleanup_at", { withTimezone: true }),
    lastCleanupError: text("last_cleanup_error"),
  },
  (table) => [
    check(
      "private_person_photo_uploads_state_check",
      sql`${table.state} in ('staged', 'active', 'retired')`,
    ),
    index("private_person_photo_uploads_cleanup_idx").on(table.state, table.lastCleanupAt),
    index("private_person_photo_uploads_person_idx").on(table.shopId, table.personId),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

/**
 * One row per "this blob should no longer exist": the local removal never waits on storage, so
 * this is the durable debt that survives a crash. `pending` and `failed` both retry.
 */
export const mediaDeletionAttempts = pgTable(
  "media_deletion_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id"),
    kind: mediaDeletionKind("kind").notNull(),
    url: text("url").notNull(),
    purgeVersions: boolean("purge_versions").notNull().default(true),
    status: mediaDeletionStatus("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: appNowTimestamp("created_at").notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    index("media_deletion_attempts_shop_status_idx").on(table.shopId, table.status),
    // The cross-shop retry pass has no shop to lead with.
    index("media_deletion_attempts_unfinished_idx")
      .on(table.createdAt)
      .where(sql`${table.status} <> 'succeeded'`),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);

/**
 * What an erasure obligation is owed against (ADR 20260803-processor-erasure-obligations).
 * `stripe_customer` DiveDay deletes itself and retries. The invoice and checkout-session
 * snapshots keep a copy no API clears, so a human attests the deletion request.
 */
export const processorErasureTarget = pgEnum("processor_erasure_target", [
  "stripe_customer",
  "stripe_invoice_snapshot",
  "stripe_checkout_session_snapshot",
]);

export const processorErasureStatus = pgEnum("processor_erasure_status", ["owed", "discharged"]);

/**
 * One row per "a processor still holds this erased diver's identity"
 * (ADR 20260803-processor-erasure-obligations), raised from orders, tips and checkouts. The
 * customer delete runs after the erasure commits, never as its condition. `external_id` is a
 * pointer; the row keeps no name, address or amount.
 */
export const processorErasureObligations = pgTable(
  "processor_erasure_obligations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * Provenance only; the person is already anonymized.
     */
    personId: uuid("person_id").notNull(),
    target: processorErasureTarget("target").notNull(),
    externalId: text("external_id").notNull(),
    /**
     * Snapshotted from the source row: a reconnected shop has a different account, and the object is
     * on the old one.
     */
    stripeAccountId: text("stripe_account_id").notNull(),
    status: processorErasureStatus("status").notNull().default("owed"),
    /** Always 0 for a target no API can discharge. */
    attempts: integer("attempts").notNull().default(0),
    /** So an owner sees why, not merely that. */
    lastError: text("last_error"),
    createdAt: appNowTimestamp("created_at").notNull(),
    dischargedAt: timestamp("discharged_at", { withTimezone: true }),
    /**
     * Null while owed, and on a customer deleted by DiveDay's own API call.
     */
    dischargedByPersonId: uuid("discharged_by_person_id"),
  },
  (table) => [
    // One obligation per processor record per shop, ever; a second erasure folds into it.
    uniqueIndex("processor_erasure_obligations_shop_target_external_unique").on(
      table.shopId,
      table.target,
      table.externalId,
    ),
    index("processor_erasure_obligations_shop_status_idx").on(table.shopId, table.status),
    check(
      "processor_erasure_obligations_discharged_consistent",
      sql`(${table.status} = 'discharged') = (${table.dischargedAt} is not null)`,
    ),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.dischargedByPersonId, peopleWithRemoved),
  ],
);

export type MediaDeletionAttempt = typeof mediaDeletionAttempts.$inferSelect;

export type ProcessorErasureObligation = typeof processorErasureObligations.$inferSelect;

export type MediaDeletionKind = (typeof mediaDeletionKind.enumValues)[number];

export type ProcessorErasureTarget = (typeof processorErasureTarget.enumValues)[number];
