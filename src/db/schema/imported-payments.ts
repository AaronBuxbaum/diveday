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
 * The direction a prior system assigns to an imported financial record. It is
 * deliberately a small, source-evidence vocabulary rather than an Order or
 * Stripe status: `payment` and `refund` can contribute to the unverified
 * import slice of the financial aggregates when their amount and currency are
 * clear; `unknown` remains visible in Orders but never changes a total.
 */
export const importedPaymentDirection = pgEnum("imported_payment_direction", [
  "payment",
  "refund",
  "unknown",
]);

/**
 * Payment and receipt history carried from another system. This is *not* an
 * `orders` row: it has no live Stripe invoice, no booking-payment effect, and
 * no authority to issue or refund money. Every value is source evidence and
 * renders as an unverified import until a future reconciliation explicitly
 * proves otherwise.
 *
 * `amountCents` / `currency` are deliberately paired and nullable. The import
 * parser fills them only for a self-identifying supported currency; those are
 * the only source rows permitted into aggregate revenue/refund math. The raw
 * `amountLabel` is always retained so staff can see exactly what the source
 * said, including an amount too ambiguous to aggregate.
 *
 * A `stripeReference` is a non-authoritative crosswalk seam, not a synthetic
 * Stripe object. It lets a later reconciliation match a source-exported
 * `in_`/`pi_`/`ch_` identifier against the real connected account without ever
 * inventing a charge or retaining card credentials.
 */
export const importedPaymentHistory = pgTable(
  "imported_payment_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    personId: uuid("person_id")
      .notNull()
      .references(() => peopleWithRemoved.id),
    /** Shop-local calendar day the source says this payment/refund occurred. */
    occurredOn: date("occurred_on").notNull(),
    /** Source-derived direction, never a local payment or order status. */
    direction: importedPaymentDirection("direction").notNull().default("unknown"),
    /** What the prior system called the sale, trip, or receipt. */
    title: text("title"),
    /** The source's own status word, preserved rather than mapped. */
    statusLabel: text("status_label"),
    /** Source money text, preserved verbatim whether it can be normalized or not. */
    amountLabel: text("amount_label"),
    /** Parsed only when the amount named a supported currency unambiguously. */
    amountCents: integer("amount_cents"),
    /** Lowercase ISO 4217 code paired with amountCents. */
    currency: text("currency"),
    /** Prior processor/order-system payment identifier, not a credential. */
    paymentReference: text("payment_reference"),
    /** Prior receipt number or reference, not a locally-issued receipt. */
    receiptReference: text("receipt_reference"),
    /** First-party re-stored receipt document only; raw external URLs are never kept. */
    receiptDocumentUrl: text("receipt_document_url"),
    /** Prior shop or source-system label the row carried. */
    sourceLabel: text("source_label"),
    /** Prior booking/order identifier that contextualizes the row. */
    sourceReference: text("source_reference"),
    /** Unverified Stripe object reference retained solely for future reconciliation. */
    stripeReference: text("stripe_reference"),
    /** Stable source/content key that makes re-imports idempotent. */
    dedupeKey: text("dedupe_key").notNull(),
    /** Always set — this table only receives imports, never hand-created payments. */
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
