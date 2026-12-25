import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appNowTimestamp } from "./columns";
import { shops } from "./core";

/**
 * One connected Stripe account per shop (Connect, Standard; 20260719-stripe-connect-orders).
 * Presence plus `charges_enabled` gates creating an order; absence fails closed.
 */
export const shopStripeAccounts = pgTable(
  "shop_stripe_accounts",
  {
    shopId: uuid("shop_id")
      .primaryKey()
      .references(() => shops.id),
    stripeAccountId: text("stripe_account_id").notNull(),
    chargesEnabled: boolean("charges_enabled").notNull().default(false),
    payoutsEnabled: boolean("payouts_enabled").notNull().default(false),
    detailsSubmitted: boolean("details_submitted").notNull().default(false),
    /**
     * The account's settlement currency (Stripe's `default_currency`). Anything that shows a
     * currency symbol or charges a card reads this, never a hardcoded "usd".
     */
    defaultCurrency: text("default_currency").notNull().default("usd"),
    /**
     * When Stripe turned card payments off on an account that had them on; set by one conditional
     * update so the owner is emailed once per change. Null for an account still onboarding.
     */
    paymentsRestrictedAt: timestamp("payments_restricted_at", { withTimezone: true }),
    connectedAt: appNowTimestamp("connected_at").notNull(),
    /** Set on an OAuth deauthorize webhook; a later reconnect clears it. */
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [uniqueIndex("shop_stripe_accounts_stripe_account_unique").on(table.stripeAccountId)],
);

/**
 * **A Stripe payout** to the shop's bank (ADR 20261012-payouts-reach-diveday). Amount,
 * currency and arrival are Stripe's verbatim; the span and fee are asked once after the paid
 * webhook, and null means Stripe did not say, never zero. Informs, never moves money.
 */
export const stripePayouts = pgTable(
  "stripe_payouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** The event's own `account`: whose bank this money went to. */
    stripeAccountId: text("stripe_account_id").notNull(),
    stripePayoutId: text("stripe_payout_id").notNull(),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    /** Stripe's own status code (`paid`, `failed`, …), verbatim. */
    status: text("status").notNull(),
    arrivalDate: timestamp("arrival_date", { withTimezone: true }).notNull(),
    /** Stripe's own failure code (`account_closed`, `no_account`, …), verbatim. */
    failureCode: text("failure_code"),
    /** The earliest and latest money this payout carries, by Stripe's `created`. */
    coveredFrom: timestamp("covered_from", { withTimezone: true }),
    coveredTo: timestamp("covered_to", { withTimezone: true }),
    /** Stripe's fees on the money this payout carries, net of fees it returned. */
    feeCents: integer("fee_cents"),
    /** The `created` time of the newest event applied; an older one never overwrites it. */
    lastEventAt: timestamp("last_event_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("stripe_payouts_stripe_payout_unique").on(table.stripePayoutId),
    index("stripe_payouts_shop_arrival_idx")
      .on(table.shopId, table.arrivalDate)
      .where(sql`${table.deletedAt} is null`),
  ],
);

export type ShopStripeAccount = typeof shopStripeAccounts.$inferSelect;

export type StripePayout = typeof stripePayouts.$inferSelect;
