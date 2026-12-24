import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { PRICING_PLAN_SOURCES, PRICING_PLANS } from "@/lib/money/billing/pricing-plans";
import { STRIPE_SUBSCRIPTION_STATUSES } from "@/lib/money/billing/standing";
import { appNowTimestamp } from "./columns";
import { shops } from "./core";
import { currencyCode, inShopCurrency } from "./currency";
import { jsonOf, textList } from "./json";

/** Stripe's subscription statuses, as stored. */
export const stripeSubscriptionStatus = pgEnum(
  "stripe_subscription_status",
  STRIPE_SUBSCRIPTION_STATUSES,
);

/** ADR 20261108-configured-pricing. */
export const pricingPlan = pgEnum("pricing_plan", PRICING_PLANS);

export const pricingPlanSource = pgEnum("pricing_plan_source", PRICING_PLAN_SOURCES);

/**
 * What a shop pays **DiveDay** on DiveDay's own Stripe account (ADR 20261007-subscription-billing);
 * one row per shop, written lazily. Stripe columns are written by the webhook alone, never the
 * redirect; both Stripe ids are unique. `free_term_ends_on` is the one column a person sets
 * (H-20260724-public-founding-shop-price).
 */
export const shopSubscriptions = pgTable(
  "shop_subscriptions",
  {
    shopId: uuid("shop_id")
      .primaryKey()
      .references(() => shops.id),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    stripeStatus: stripeSubscriptionStatus("stripe_status"),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    /**
     * Stripe's `created` on the last event applied; an older event is refused, so order cannot walk a
     * canceled subscription back.
     */
    lastSubscriptionEventAt: timestamp("last_subscription_event_at", { withTimezone: true }),
    /**
     * The last Checkout session "Add a card" opened, settled at Stripe before another opens, so two
     * tabs never pay twice.
     */
    stripeCheckoutSessionId: text("stripe_checkout_session_id"),
    freeTermEndsOn: date("free_term_ends_on", { mode: "string" }),
    firstPaidAt: timestamp("first_paid_at", { withTimezone: true }),
    /**
     * When the subscription was first linked; money recorded before it is never billed
     * (ADR 20261124-free-shops-no-trial).
     */
    subscribedAt: timestamp("subscribed_at", { withTimezone: true }),
    /**
     * The plan (ADR 20261108-configured-pricing); read only through `effectivePricing`.
     */
    pricingPlan: pricingPlan("pricing_plan"),
    pricingPlanSource: pricingPlanSource("pricing_plan_source"),
    pricingPlanSetAt: timestamp("pricing_plan_set_at", { withTimezone: true }),
    /**
     * The assigned arm, kept so an override can be undone.
     */
    assignedPricingPlan: pricingPlan("assigned_pricing_plan"),
    /**
     * **The numbers this shop was sold**, snapshotted, whatever `PRICING_*` says later.
     */
    planMonthlyCents: integer("plan_monthly_cents"),
    planBasisPoints: integer("plan_basis_points"),
    subscriptionCurrency: currencyCode("subscription_currency"),
    /**
     * Every paid invoice's `amount_paid`, counted once through the event ledger.
     */
    paidTotalCents: integer("paid_total_cents").notNull().default(0),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("shop_subscriptions_stripe_customer_unique").on(table.stripeCustomerId),
    uniqueIndex("shop_subscriptions_stripe_subscription_unique").on(table.stripeSubscriptionId),
    check(
      "shop_subscriptions_pricing_plan_source_check",
      sql`(${table.pricingPlan} is null) = (${table.pricingPlanSource} is null)`,
    ),
    check(
      "shop_subscriptions_plan_numbers_check",
      sql`(${table.planMonthlyCents} is null or ${table.planMonthlyCents} between 0 and 100000) and (${table.planBasisPoints} is null or ${table.planBasisPoints} between 0 and 1000)`,
    ),
  ],
);

/**
 * **One closed month of a percent-plan shop** (ADR 20261108-configured-pricing), written by the
 * monthly cron. The unique `(shop_id, month)` makes it idempotent, and a retry reports the same
 * `stripe_meter_identifier`. `month` is the first day, shop-local.
 */
export const pricingVolumeStatements = pgTable(
  "pricing_volume_statements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    month: date("month", { mode: "string" }).notNull(),
    coversFrom: timestamp("covers_from", { withTimezone: true }).notNull(),
    coversTo: timestamp("covers_to", { withTimezone: true }).notNull(),
    currency: currencyCode("currency").notNull().default("usd"),
    /** Retained for original-rate credits. */
    collections: jsonOf(
      "collections",
      z.array(z.strictObject({ entryId: z.number(), amountCents: z.number() })),
    )
      .notNull()
      .default([]),
    heldCheckouts: jsonOf("held_checkouts", textList).notNull().default([]),
    /** Fee before crediting refunds of an earlier statement. */
    grossFeeCents: integer("gross_fee_cents").notNull().default(0),
    /** Original-rate fee credits received here, including any carry. */
    refundCreditCents: integer("refund_credit_cents").notNull().default(0),
    /** In this currency, never repriced at a later rate. */
    feeCreditCarryCents: integer("fee_credit_carry_cents").notNull().default(0),
    /** By original statement, so a replay never credits one twice. */
    credits: jsonOf(
      "credits",
      z.array(
        z.strictObject({ statementId: z.string(), basisCents: z.number(), feeCents: z.number() }),
      ),
    )
      .notNull()
      .default([]),
    /** Less same-month reversals, in minor units. */
    monthCollectedCents: integer("month_card_cents").notNull().default(0),
    /** Credited at the original rate. */
    lateRefundCents: integer("late_refund_cents").notNull().default(0),
    /** Prior refunds adjust fees, not this volume. */
    volumeCents: integer("volume_cents").notNull(),
    /** The shop's snapshot when the month closed. */
    basisPoints: integer("basis_points").notNull(),
    feeCents: integer("fee_cents").notNull(),
    /** `diveday-fee-<shopId>-<yyyy-mm>`. */
    stripeMeterIdentifier: text("stripe_meter_identifier").notNull(),
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    /**
     * Stamped before the first send; set without `reported_at` is unknown. Past Stripe's 24-hour
     * window the close asks the meter first, so nothing is billed twice.
     */
    firstReportAttemptAt: timestamp("first_report_attempt_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("pricing_volume_statements_shop_month_unique").on(
      table.shopId,
      table.month,
      table.currency,
    ),
    check("pricing_volume_statements_fee_check", sql`${table.feeCents} >= 0`),
  ],
);

/**
 * Append-only received-money lots and their reversals, in native minor units with no exchange
 * rate. One source per lot; writers hold the source row lock while appending.
 */
export const collectionEntries = pgTable(
  "collection_entries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    sourceType: text("source_type").$type<"order" | "checkout" | "booking">().notNull(),
    sourceId: uuid("source_id").notNull(),
    currency: currencyCode("currency").notNull(),
    method: text("method").notNull(),
    amountCents: integer("amount_cents").notNull(),
    reversesEntryId: bigint("reverses_entry_id", { mode: "number" }),
    /** The exact source facts used, not a future reread. */
    evidence: jsonb("evidence").$type<Record<string, number | string | boolean | null>>().notNull(),
    /** First exact checkout evidence keeps its completion time. */
    recordedAt: appNowTimestamp("recorded_at").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    ...inShopCurrency(table.shopId, table.currency, shops),
    uniqueIndex("collection_entries_shop_id_unique").on(table.shopId, table.id),
    index("collection_entries_source_idx").on(
      table.shopId,
      table.sourceType,
      table.sourceId,
      table.id,
    ),
    index("collection_entries_month_idx").on(table.shopId, table.recordedAt),
    foreignKey({
      name: "collection_entries_reversal_shop_fk",
      columns: [table.shopId, table.reversesEntryId],
      foreignColumns: [table.shopId, table.id],
    }),
    check(
      "collection_entries_source_check",
      sql`${table.sourceType} in ('order', 'checkout', 'booking')`,
    ),
    check(
      "collection_entries_reversal_check",
      sql`${table.amountCents} <> 0 and (${table.amountCents} > 0 or ${table.reversesEntryId} is not null)`,
    ),
  ],
);
