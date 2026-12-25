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
import { z } from "zod";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { currencyCode, inShopCurrency } from "./currency";
import { divePackages } from "./dive-packages";
import { jsonOf } from "./json";
import { orderLifecycleChecks } from "./order-lifecycle";

/**
 * Raised by staff or bought by a diver on the public pages, recorded at insert
 * (ADR 20260822-a-package-is-entitlements-not-money).
 */
export const orderSource = pgEnum("order_source", ["staff", "public"]);

export const orderStatus = pgEnum("order_status", [
  "open",
  "paid",
  "void",
  "uncollectible",
  /**
   * Part refunded: `amount_paid_cents` is still positive and still revenue, and the
   * remainder may still be refunded.
   */
  "partly_refunded",
  "refunded",
]);

/**
 * How an order's money was taken (ADR 20261009-counter-payments). `cash` and `card_machine`
 * are counter money outside Stripe, and every Stripe operation refuses such an order.
 */
export const orderCollection = pgEnum("order_collection", [
  "stripe_invoice",
  "local_invoice",
  "cash",
  "card_machine",
  "bank_transfer",
  "other",
  /**
   * Charged to a hotel guest's room (ADR 20261009-counter-payments); counter money with the
   * room number.
   */
  "room_charge",
]);

/** `other` is free-form for what this catalog does not anticipate. */
export const orderLineItemKind = pgEnum("order_line_item_kind", [
  "trip_fee",
  "course_fee",
  /** The agency e-learning code, billed as its own line beside course_fee. */
  "e_learning_fee",
  "rental",
  /** Enriched air, charged per dive on top of the trip fee. */
  "nitrox",
  "deposit",
  /**
   /** A prepaid dive package (ADR 20260822-a-package-is-entitlements-not-money), its own kind for revenue reporting. */
  "dive_package",
  "pass_through_fee",
  "merchandise",
  "other",
]);

/**
 * A shop-issued order/invoice mirroring its Stripe invoice (20260719-stripe-connect-orders);
 * `booking_id` is optional so an order can stand alone.
 */
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id"),
    /** Null only for a standalone walk-in receipt; never a booking or invoice. */
    personId: uuid("person_id"),
    createdByPersonId: uuid("created_by_person_id").notNull(),
    status: orderStatus("status").notNull().default("open"),
    /** `public` is a diver's own purchase, created by the diver; `staff` is everything else. */
    source: orderSource("source").notNull().default("staff"),
    currency: currencyCode("currency").notNull(),
    totalCents: integer("total_cents").notNull(),
    /** Shop-configured conservation/park fee charged separately per diver. */
    passThroughCents: integer("pass_through_cents").notNull().default(0),
    taxInclusive: boolean("tax_inclusive").notNull().default(false),
    taxCents: integer("tax_cents").notNull().default(0),
    /** Separately recorded gratuity included in the received total; excluded from fees. */
    tipCents: integer("tip_cents").notNull().default(0),
    /** Immutable original split for a locally recorded receipt, including zero-basis sales. */
    counterReceipt: jsonOf(
      "counter_receipt",
      z.strictObject({
        taxCents: z.number(),
        taxKnown: z.boolean(),
        tipCents: z.number(),
        passThroughCents: z.number(),
        reference: z.string().nullable(),
      }),
    ),
    amountPaidCents: integer("amount_paid_cents").notNull().default(0),
    /**
     * Sum of every refund, in minor units, never reset; `amount_paid_cents` is what is still held,
     * so gross captured is their sum. Incremented by what Stripe reports refunding, never by what
     * was asked for (ADR 20260806-stale-quote-and-refund-lock).
     */
    refundedCents: integer("refunded_cents").notNull().default(0),
    description: text("description"),
    /** How the money was taken; anything but `stripe_invoice` has no Stripe ids. */
    collection: orderCollection("collection").notNull().default("stripe_invoice"),
    stripeAccountId: text("stripe_account_id"),
    stripeCustomerId: text("stripe_customer_id"),
    stripeInvoiceId: text("stripe_invoice_id"),
    /**
     * The PaymentIntent that paid the invoice: the only handle `charge.refunded` and
     * `charge.dispute.*` carry back (ADR 20261009-stripe-reversals-reach-diveday). Null until paid.
     */
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    hostedInvoiceUrl: text("hosted_invoice_url"),
    invoicePdfUrl: text("invoice_pdf_url"),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    /**
     * When an open invoice was claimed for counter money and Stripe has not answered yet; a stamp
     * older than `PAYMENT_CLAIM_STALE_AFTER_MS` belonged to a call that died.
     */
    counterClaimedAt: timestamp("counter_claimed_at", { withTimezone: true }),
    /** The room a `room_charge` order was charged to, as the front desk names it. */
    roomNumber: text("room_number"),
    /** The hotel holding that room, when the shop names one. */
    roomHotel: text("room_hotel"),
    /**
     * When the nightly sweep last failed to void this unpaid public package invoice, and how often.
     * A refused one waits a few nights so it cannot fill the sweep's batch.
     */
    autoVoidFailedAt: timestamp("auto_void_failed_at", { withTimezone: true }),
    autoVoidFailures: integer("auto_void_failures").notNull().default(0),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    ...inShopCurrency(table.shopId, table.currency, shops),
    // Person first, so deleting a person probes this FK by index (`people-fk-indexes.test.ts`).
    index("orders_person_id_idx").on(table.personId),
    uniqueIndex("orders_stripe_invoice_unique").on(table.stripeInvoiceId),
    index("orders_stripe_payment_intent_idx").on(table.stripePaymentIntentId),
    index("orders_shop_status_idx").on(table.shopId, table.status),
    index("orders_shop_booking_idx").on(table.shopId, table.bookingId),
    index("orders_shop_person_idx").on(table.shopId, table.personId),
    // A leading-wildcard description search needs a trigram index.
    index("orders_description_trgm_idx").using("gin", sql`${table.description} gin_trgm_ops`),
    check(
      "orders_anonymous_counter_only",
      sql`${table.personId} is not null or (
      ${table.counterReceipt} is not null and ${table.bookingId} is null
      and ${table.source}::text = 'staff'
      and ${table.collection}::text in ('cash', 'card_machine', 'bank_transfer', 'other')
      and ${table.status}::text in ('paid', 'partly_refunded', 'refunded', 'void')
      and ${table.stripeInvoiceId} is null and ${table.stripeCustomerId} is null
      and ${table.stripePaymentIntentId} is null and ${table.stripeAccountId} is null
    )`,
    ),
    check(
      "orders_local_invoice_unpaid",
      sql`${table.collection}::text <> 'local_invoice' or (
      ${table.personId} is not null and ${table.bookingId} is null and ${table.source}::text = 'staff'
      and ${table.status}::text in ('open', 'void') and ${table.amountPaidCents} = 0
      and ${table.counterReceipt} is null and ${table.totalCents} > 0
      and ${table.stripeAccountId} is null and ${table.stripeCustomerId} is null
      and ${table.stripeInvoiceId} is null and ${table.stripePaymentIntentId} is null
    )`,
    ),
    check("orders_total_nonnegative", sql`${table.totalCents} >= 0`),
    check(
      "orders_tip_bounds",
      sql`${table.tipCents} >= 0 and ${table.tipCents} <= ${table.amountPaidCents}`,
    ),

    check(
      "orders_room_charge_names_room",
      // `::text`, so the check never names the enum value it is created with:
      // Postgres refuses a new enum value used in the transaction that adds it.
      sql`(${table.collection}::text = 'room_charge') = (${table.roomNumber} is not null)`,
    ),
    check(
      "orders_room_hotel_only_on_room_charge",
      sql`${table.roomHotel} is null or ${table.collection}::text = 'room_charge'`,
    ),
    check("orders_pass_through_nonnegative", sql`${table.passThroughCents} >= 0`),
    check("orders_tax_nonnegative", sql`${table.taxCents} >= 0`),
    check("orders_amount_paid_nonnegative", sql`${table.amountPaidCents} >= 0`),
    check("orders_refunded_nonnegative", sql`${table.refundedCents} >= 0`),
    check("orders_auto_void_failures_nonnegative", sql`${table.autoVoidFailures} >= 0`),
    ...orderLifecycleChecks(table),
    /**
     * A Stripe invoice carries all three ids; counter money carries none, or a settled invoice's
     * three without a PaymentIntent. The ids stay so erasure can file the customer's deletion.
     */
    check(
      "orders_stripe_ids_match_collection",
      sql`(${table.collection} = 'stripe_invoice' and ${table.stripeAccountId} is not null and ${table.stripeCustomerId} is not null and ${table.stripeInvoiceId} is not null) or (${table.collection} <> 'stripe_invoice' and ${table.stripePaymentIntentId} is null and ((${table.stripeAccountId} is null and ${table.stripeCustomerId} is null and ${table.stripeInvoiceId} is null) or (${table.stripeAccountId} is not null and ${table.stripeCustomerId} is not null and ${table.stripeInvoiceId} is not null)))`,
    ),
    /** A counter claim exists only on an open invoice whose method is counter money. */
    check(
      "orders_counter_claim_open",
      sql`${table.counterClaimedAt} is null or (${table.status} = 'open' and ${table.collection} <> 'stripe_invoice' and ${table.stripeInvoiceId} is not null)`,
    ),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    uniqueIndex("orders_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

export const orderLineItems = pgTable(
  "order_line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    orderId: uuid("order_id").notNull(),
    /** Set for a package line so a later paid webhook can grant it. */
    packageId: uuid("package_id"),
    kind: orderLineItemKind("kind").notNull().default("other"),
    description: text("description").notNull(),
    quantity: integer("quantity").notNull().default(1),
    unitAmountCents: integer("unit_amount_cents").notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("order_line_items_order_idx").on(table.orderId),
    check("order_line_items_quantity_positive", sql`${table.quantity} > 0`),
    check("order_line_items_unit_amount_nonnegative", sql`${table.unitAmountCents} >= 0`),
    sameShopKey(table.shopId, table.orderId, orders),
    sameShopKey(table.shopId, table.packageId, divePackages),
  ],
);

export type Order = typeof orders.$inferSelect;

export type OrderStatus = (typeof orderStatus.enumValues)[number];
export type OrderCollection = (typeof orderCollection.enumValues)[number];

export type OrderLineItemKind = (typeof orderLineItemKind.enumValues)[number];
