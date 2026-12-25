import { sql } from "drizzle-orm";
import {
  bigint,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { jsonObject, jsonOf, textRecord } from "./json";

export const shopBackupDestinations = pgTable("shop_backup_destinations", {
  /** One per shop; reconfiguring is an upsert. */
  shopId: uuid("shop_id")
    .primaryKey()
    .references(() => shops.id),
  /**
   * The S3-compatible origin (SigV4). HTTPS only, never a loopback or private host: the server makes
   * the request.
   */
  endpoint: text("endpoint").notNull(),
  /** Part of the signature, not routing ("auto" for R2). */
  region: text("region").notNull(),
  bucket: text("bucket").notNull(),
  /** Empty means the bucket root. */
  prefix: text("prefix").notNull().default(""),
  /**
   * Stored plain, like a Stripe account id, and shown back to staff.
   */
  accessKeyId: text("access_key_id").notNull(),
  /**
   * Sealed (`secret-box.ts`); never returned to a caller or a UI.
   */
  secretAccessKeySealed: text("secret_access_key_sealed").notNull(),
  connectedAt: appNowTimestamp("connected_at").notNull(),
  /** Proven, not merely saved. */
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  updatedAt: appNowTimestamp("updated_at").notNull(),
});

export const backupDeliveryStatus = pgEnum("backup_delivery_status", [
  "started",
  "succeeded",
  "failed",
  "superseded",
]);

export const backupDeliveryTrigger = pgEnum("backup_delivery_trigger", ["scheduled", "manual"]);

/**
 * One row per backup attempt: inserted `started` and finished in place, so a crash leaves an
 * honest row. `error_code` is a code (ADR 20260731-domain-layer-copy-leaks).
 */
export const shopBackupDeliveries = pgTable(
  "shop_backup_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * The ISO week covered ("2026-W32"); the cron skips a week already delivered.
     */
    periodKey: text("period_key").notNull(),
    trigger: backupDeliveryTrigger("trigger").notNull(),
    status: backupDeliveryStatus("status").notNull(),
    /** Prefix included. */
    objectKey: text("object_key"),
    /** Bigint: a photo-heavy shop clears 2 GiB. */
    byteCount: bigint("byte_count", { mode: "number" }),
    errorCode: text("error_code"),
    startedAt: appNowTimestamp("started_at").notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("shop_backup_deliveries_shop_started_idx").on(table.shopId, table.startedAt),
    index("shop_backup_deliveries_shop_period_idx").on(table.shopId, table.periodKey),
  ],
);

/**
 * One scheduled claim per shop and ISO week; attempt tokens fence late workers. Kept 400 days.
 */
export const shopBackupDeliveryClaims = pgTable(
  "shop_backup_delivery_claims",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    periodKey: text("period_key").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.shopId, table.periodKey] }),
    index("shop_backup_delivery_claims_lease_idx").on(table.leaseUntil),
  ],
);

/**
 * The platform's per-shop scheduler checkpoint, apart from shop-visible history.
 */
export const platformBackupProgress = pgTable(
  "platform_backup_progress",
  {
    shopId: uuid("shop_id")
      .primaryKey()
      .references(() => shops.id, { onDelete: "cascade" }),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
  },
  (table) => [
    index("platform_backup_progress_attempted_idx").on(table.lastAttemptAt),
    index("platform_backup_progress_lease_idx").on(table.leaseUntil),
  ],
);

/** Closed: a new provider needs a registry entry. */
export const integrationProvider = pgEnum("integration_provider", [
  "shopify",
  "quickbooks",
  "zapier",
  "square",
]);

export const integrationConnectionStatus = pgEnum("integration_connection_status", [
  "connected",
  "error",
]);

export const integrationDeliveryStatus = pgEnum("integration_delivery_status", [
  "pending",
  "processing",
  "delivered",
  "failed",
]);

/** Secrets and OAuth tokens live sealed in `credentials_sealed`. */
const integrationSettings = z.strictObject({
  eventTypes: z.array(z.string()).optional(),
  shopDomain: z.string().optional(),
  environment: z.enum(["sandbox", "production"]).optional(),
  incomeAccountId: z.string().optional(),
  squareLocationId: z.string().optional(),
  squareLocationName: z.string().optional(),
});
export type IntegrationSettings = z.infer<typeof integrationSettings>;

/** The one encrypted credential envelope shared by OAuth and webhook providers. */
export type IntegrationCredentials = Record<string, string | number | undefined>;

/** One connected provider per shop. */
export const shopIntegrations = pgTable(
  "shop_integrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    provider: integrationProvider("provider").notNull(),
    status: integrationConnectionStatus("status").notNull().default("connected"),
    externalAccountId: text("external_account_id"),
    /** Never a token or URL secret. */
    externalLabel: text("external_label"),
    credentialsSealed: text("credentials_sealed").notNull(),
    settings: jsonOf("settings", integrationSettings).notNull().default({}),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    connectedAt: appNowTimestamp("connected_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
    /**
     * Soft delete (ADR 20260820-every-delete-is-soft): the outbox and the QuickBooks id map must
     * survive a disconnect. The unique index covers live rows so a reconnect inserts beside it.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("shop_integrations_shop_provider_unique")
      .on(table.shopId, table.provider)
      .where(sql`${table.deletedAt} is null`),
    index("shop_integrations_shop_status_idx").on(table.shopId, table.status),
    uniqueIndex("shop_integrations_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** Only the hash of the browser state is stored. */
export const integrationOauthStates = pgTable(
  "integration_oauth_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stateHash: text("state_hash").notNull(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull(),
    provider: integrationProvider("provider").notNull(),
    context: jsonOf("context", textRecord).notNull().default({}),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("integration_oauth_states_hash_unique").on(table.stateHash),
    index("integration_oauth_states_expiry_idx").on(table.expiresAt),
    index("integration_oauth_states_person_idx").on(table.shopId, table.personId),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved, { onDelete: "cascade" }),
  ],
);

/** The idempotency key makes replays harmless. */
export const integrationEvents = pgTable(
  "integration_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payload: jsonOf("payload", jsonObject).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("integration_events_shop_idempotency_unique").on(
      table.shopId,
      table.idempotencyKey,
    ),
    index("integration_events_shop_created_idx").on(table.shopId, table.createdAt),
    uniqueIndex("integration_events_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** The retryable outbox. */
export const integrationDeliveries = pgTable(
  "integration_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    integrationId: uuid("integration_id").notNull(),
    eventId: uuid("event_id").notNull(),
    status: integrationDeliveryStatus("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: appNowTimestamp("next_attempt_at").notNull(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("integration_deliveries_integration_event_unique").on(
      table.integrationId,
      table.eventId,
    ),
    index("integration_deliveries_due_idx").on(table.status, table.nextAttemptAt),
    index("integration_deliveries_shop_created_idx").on(table.shopId, table.createdAt),
    sameShopKey(table.shopId, table.eventId, integrationEvents, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.integrationId, shopIntegrations, { onDelete: "cascade" }),
  ],
);

/**
 * Source record to provider record, keyed on `(shop_id, provider)`, never a connection row: it is
 * the only thing stopping a duplicate QuickBooks customer after a reconnect.
 */
export const integrationSyncRecords = pgTable(
  "integration_sync_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    provider: integrationProvider("provider").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    operation: text("operation").notNull(),
    externalId: text("external_id").notNull(),
    /** Never raw provider payloads or card data. */
    receiptEvidence: jsonOf(
      "receipt_evidence",
      z.strictObject({
        environment: z.enum(["sandbox", "production"]),
        merchantId: z.string(),
        paymentId: z.string(),
        locationId: z.string(),
        currency: z.string(),
        totalCents: z.number(),
        tipCents: z.number(),
        refundedCents: z.number(),
        receiptNumber: z.string().nullable(),
        status: z.string(),
      }),
    ),
    lastSyncedAt: appNowTimestamp("last_synced_at").notNull(),
    lastError: text("last_error"),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("integration_sync_records_source_unique").on(
      table.shopId,
      table.provider,
      table.sourceType,
      table.sourceId,
      table.operation,
    ),
    // One Square payment evidences one order, even across shops sharing a merchant.
    uniqueIndex("integration_sync_records_square_receipt_unique")
      .on(table.externalId)
      .where(
        sql`${table.sourceType} = 'square_payment_receipt' and ${table.operation} = 'receipt'`,
      ),
    index("integration_sync_records_external_idx").on(
      table.shopId,
      table.provider,
      table.externalId,
    ),
  ],
);

export type ShopBackupDestination = typeof shopBackupDestinations.$inferSelect;

export type ShopBackupDelivery = typeof shopBackupDeliveries.$inferSelect;

export type BackupDeliveryTrigger = (typeof backupDeliveryTrigger.enumValues)[number];

export type IntegrationProvider = (typeof integrationProvider.enumValues)[number];

export type IntegrationConnectionStatus = (typeof integrationConnectionStatus.enumValues)[number];

export type IntegrationDeliveryStatus = (typeof integrationDeliveryStatus.enumValues)[number];

export type ShopIntegration = typeof shopIntegrations.$inferSelect;

export type IntegrationOauthState = typeof integrationOauthStates.$inferSelect;

export type IntegrationEvent = typeof integrationEvents.$inferSelect;

export type IntegrationDelivery = typeof integrationDeliveries.$inferSelect;

export type IntegrationSyncRecord = typeof integrationSyncRecords.$inferSelect;
