import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { SHOP_MILESTONES } from "@/lib/reports/founder-metrics";
import type {
  SetupReceiptError,
  SetupReceiptStatus,
} from "@/lib/shop-setup/setup-request-receipts";
import { pricingPlan } from "./billing";
import { appNowTimestamp } from "./columns";
import { shops } from "./core";

/**
 * **A shop asking DiveDay to set it up** (ADR 20261007-setup-request-form): platform-level, no
 * `shop_id`, nothing a shop reads. Holds a person's contact details, so it is pruned after 365
 * days or sooner on request. `notified_at` shows a row the onboarding mail never reached.
 */
export const setupRequests = pgTable(
  "setup_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopName: text("shop_name").notNull(),
    /** As typed. */
    region: text("region").notNull(),
    /**
     * The form's three boxes, any mix.
     */
    runsBoat: boolean("runs_boat").notNull(),
    runsShore: boolean("runs_shore").notNull().default(false),
    runsPool: boolean("runs_pool").notNull().default(false),
    currentSystem: text("current_system").notNull(),
    /**
     * The named system's switching-guide slug (`MIGRATION_GUIDE_SLUGS`); null when it has none.
     */
    currentSystemGuide: text("current_system_guide"),
    contactName: text("contact_name").notNull(),
    email: text("email").notNull(),
    phone: text("phone"),
    source: text("source").notNull(),
    /** So the first reply can match it. */
    locale: text("locale").notNull(),
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    /** Null except from the public action. */
    receiptStatus: text("receipt_status").$type<SetupReceiptStatus>(),
    receiptClaimedAt: timestamp("receipt_claimed_at", { withTimezone: true }),
    receiptProviderMessageId: varchar("receipt_provider_message_id", { length: 256 }),
    receiptErrorCode: text("receipt_error_code").$type<SetupReceiptError>(),
    /**
     * The pricing arm shown (ADR 20261022-pricing-ab-test), from the `dd_pricing` cookie; null while
     * the test is off.
     */
    pricingPlan: pricingPlan("pricing_plan"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("setup_requests_created_idx").on(table.createdAt),
    index("setup_requests_receipt_claimed_idx").on(table.receiptClaimedAt),
    check(
      "setup_requests_receipt_status_check",
      sql`${table.receiptStatus} in ('pending', 'claimed', 'accepted', 'failed', 'unknown', 'suppressed')`,
    ),
    check(
      "setup_requests_receipt_error_check",
      sql`${table.receiptErrorCode} in ('address_cooldown', 'global_limit', 'not_configured', 'invalid_test_recipient', 'throttled', 'rejected', 'provider_rejected', 'provider_unavailable', 'network_error', 'invalid_response', 'send_exception')`,
    ),
  ],
);

export type SetupRequest = typeof setupRequests.$inferSelect;

/**
 * **One entry into the live demo**, for the founder digest (ADR 20261007-founder-metrics). Not
 * keyed to the demo shop, which the reaper deletes. No personal data. Pruned on
 * `RETENTION_DAYS.demo_entries`.
 */
export const demoEntries = pgTable(
  "demo_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Clamped by `eventSource`, or "unknown". */
    source: text("source").notNull(),
    role: text("role").notNull(),
    enteredAt: appNowTimestamp("entered_at").notNull(),
  },
  (table) => [index("demo_entries_entered_idx").on(table.enteredAt)],
);

/**
 * **A demo shop built ahead of time for one prospect** (ADR 20261116-demo-previews). Three signals
 * so a mail scanner's fetch never reads as interest; only `active_*` is a person. No FK to the
 * shop, which the reaper deletes. The id is the link's capability. Pruned on
 * `RETENTION_DAYS.demo_previews`.
 */
export const demoPreviews = pgTable(
  "demo_previews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * By id, never slug: a reaped shop's slug can be drawn again by a stranger's demo.
     */
    demoShopId: uuid("demo_shop_id").notNull(),
    /** At build time, for the founder's list. */
    shopSlug: text("shop_slug").notNull(),
    prospectName: text("prospect_name").notNull(),
    prospectSite: text("prospect_site"),
    /**
     * Shop-local "HH:MM" departure times the demo's day boats move to at seed or reset; empty keeps
     * the samples.
     */
    departureTimes: text("departure_times").array().notNull().default(sql`'{}'::text[]`),
    /** Worn by the demo's two hulls in order; empty keeps the samples. */
    boatNames: text("boat_names").array().notNull().default(sql`'{}'::text[]`),
    createdAt: appNowTimestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    fetchCount: integer("fetch_count").notNull().default(0),
    firstFetchedAt: timestamp("first_fetched_at", { withTimezone: true }),
    openCount: integer("open_count").notNull().default(0),
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
    activeCount: integer("active_count").notNull().default(0),
    firstActiveAt: timestamp("first_active_at", { withTimezone: true }),
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("demo_previews_demo_shop_key").on(table.demoShopId),
    index("demo_previews_created_idx").on(table.createdAt),
    check(
      "demo_previews_counts_check",
      sql`${table.fetchCount} >= 0 and ${table.openCount} >= 0 and ${table.activeCount} >= 0`,
    ),
  ],
);

export type DemoPreview = typeof demoPreviews.$inferSelect;

export const shopMilestone = pgEnum("shop_milestone", SHOP_MILESTONES);

/**
 * **When a shop first reached each activation step** (ADR 20261007-founder-metrics): one row per
 * shop per milestone, written once. `stall_alerted_at` reports each stall once.
 */
export const shopMilestones = pgTable(
  "shop_milestones",
  {
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    milestone: shopMilestone("milestone").notNull(),
    reachedAt: timestamp("reached_at", { withTimezone: true }).notNull(),
    stallAlertedAt: timestamp("stall_alerted_at", { withTimezone: true }),
  },
  (table) => [primaryKey({ columns: [table.shopId, table.milestone] })],
);
