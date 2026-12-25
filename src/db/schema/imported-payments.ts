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

/**
 * Source evidence only: `payment` and `refund` with a clear amount join the unverified import
 * slice of the aggregates; `unknown` never changes a total.
 */
export const importedPaymentDirection = pgEnum("imported_payment_direction", [
  "payment",
  "refund",
  "unknown",
]);
export type ImportedPaymentDirection = (typeof importedPaymentDirection.enumValues)[number];

/**
 * Payment history from another system: never an `orders` row and no authority over money. Amount
 * and currency are set only for a self-identifying currency; `amountLabel` keeps the source text.
 * `stripeReference` is a crosswalk seam, never a synthetic Stripe object.
 */
export const importedPaymentHistory = pgTable(
  "imported_payment_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id").notNull(),
    /** Shop-local calendar day. */
    occurredOn: date("occurred_on").notNull(),
    /** Never a local payment or order status. */
    direction: importedPaymentDirection("direction").notNull().default("unknown"),
    title: text("title"),
    /** Preserved, never mapped. */
    statusLabel: text("status_label"),
    /** Verbatim. */
    amountLabel: text("amount_label"),
    /** Only for an unambiguous supported currency. */
    amountCents: integer("amount_cents"),
    /** Lowercase ISO 4217, paired with `amountCents`. */
    currency: text("currency"),
    /** Not a credential. */
    paymentReference: text("payment_reference"),
    receiptReference: text("receipt_reference"),
    /** First-party re-stored only; raw external URLs are never kept. */
    receiptDocumentUrl: text("receipt_document_url"),
    sourceLabel: text("source_label"),
    sourceReference: text("source_reference"),
    /** Unverified; for future reconciliation only. */
    stripeReference: text("stripe_reference"),
    /** Makes re-imports idempotent. */
    dedupeKey: text("dedupe_key").notNull(),
    /** Imports only. */
    importedAt: timestamp("imported_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("imported_payment_history_shop_person_idx").on(
      table.shopId,
      table.personId,
      table.occurredOn,
    ),
    index("imported_payment_history_shop_date_idx").on(table.shopId, table.occurredOn),
    index("imported_payment_history_shop_currency_direction_idx").on(
      table.shopId,
      table.currency,
      table.direction,
      table.occurredOn,
    ),
    uniqueIndex("imported_payment_history_shop_person_dedupe_unique").on(
      table.shopId,
      table.personId,
      table.dedupeKey,
    ),
    check(
      "imported_payment_history_amount_nonnegative",
      sql`${table.amountCents} IS NULL OR ${table.amountCents} >= 0`,
    ),
    check(
      "imported_payment_history_amount_currency_pair",
      sql`(${table.amountCents} IS NULL AND ${table.currency} IS NULL) OR (${table.amountCents} IS NOT NULL AND ${table.currency} IS NOT NULL)`,
    ),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
  ],
);
