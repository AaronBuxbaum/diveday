import { eq, sql } from "drizzle-orm";
import {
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
  pgView,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { LAST_MINUTE_DISCOUNT_MAX, LAST_MINUTE_DISCOUNT_MIN } from "@/lib/money/last-minute-list";
import { PROMO_DISCOUNT_MAX, PROMO_DISCOUNT_MIN, PROMO_SCOPES } from "@/lib/money/promo-codes";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { currencyCode, inShopCurrency } from "./currency";
import { checkoutCompletedStamped, orderLifecycleChecks } from "./order-lifecycle";
import { tripsWithDeleted } from "./trips";

/** What a shop-wide promo code may be spent on; `all` is both. */
export const shopPromoScope = pgEnum("shop_promo_scope", PROMO_SCOPES);

/** `fun_dives` excludes course sessions (ADR 20260822-a-package-is-entitlements-not-money). */
export const divePackageScope = pgEnum("dive_package_scope", ["all", "fun_dives"]);

export type DivePackageScope = (typeof divePackageScope.enumValues)[number];

/**
 * Where a deal is in its life. `pending` is inserted before either Stripe call,
 * so a crash mid-mint leaves evidence rather than nothing; `active` once Stripe
 * holds the coupon and promotion code; `failed` when the mint lost; `disabled`
 * when staff switched a shop-wide code off. A trip deal is never `disabled`.
 */
export const dealStatus = pgEnum("deal_status", ["pending", "active", "disabled", "failed"]);

/**
 * **A deal: one discount a shop mints on its own Stripe account** (ADR 20261103-a-deal-is-one-row):
 * a shop-wide code (`trip_id` null) or a last-minute deal for one departure (`trip_id` set).
 * Stripe enforces expiry and caps; a redemption is a completed checkout carrying `deal_id`
 */
export const deals = pgTable(
  "deals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /**
     * The departure a last-minute deal was sent for; null for a shop-wide code. Tied to the
     * deal's own shop by `deals_shop_trip_fk`, so a deal cannot name another shop's departure.
     */
    tripId: uuid("trip_id"),
    /**
     * Normalized upper case (`normalizePromoCode`). Unique per shop across both kinds, as
     * Stripe holds it on one account.
     */
    code: text("code").notNull(),
    /** Staff's own note about what a shop-wide code is for; never shown to a diver. */
    description: text("description"),
    /** Percent off; exactly one of this and `discountAmountCents` is set (`deals_one_discount`). */
    discountPercent: integer("discount_percent"),
    /**
     * A fixed amount off, in minor units, taken once off the whole checkout and never below zero,
     * as Stripe's `amount_off` coupon stops at the session total (`discountOffCents`).
     */
    discountAmountCents: integer("discount_amount_cents"),
    /** What a shop-wide code may be spent on. A last-minute deal covers its own trip and reads `all`. */
    scope: shopPromoScope("scope").notNull().default("all"),
    status: dealStatus("status").notNull().default("pending"),
    /** Null means "live now". A last-minute deal is live from the moment it is sent. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    /** Null means no end date. A last-minute deal's is pinned to the departure at creation. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Null is unlimited; a last-minute deal holds the open seats it went out with, for the checkout's own cap. */
    maxRedemptions: integer("max_redemptions"),
    stripeCouponId: text("stripe_coupon_id"),
    stripePromotionCodeId: text("stripe_promotion_code_id"),
    /** How many last-minute-list entries a last-minute deal's email went to; 0 for a shop-wide code. */
    recipientCount: integer("recipient_count").notNull().default(0),
    createdByPersonId: uuid("created_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "deals_shop_trip_fk",
      columns: [table.shopId, table.tripId],
      foreignColumns: [tripsWithDeleted.shopId, tripsWithDeleted.id],
    }),
    index("deals_shop_created_idx").on(table.shopId, table.createdAt),
    index("deals_trip_created_idx")
      .on(table.tripId, table.createdAt)
      .where(sql`${table.tripId} is not null`),
    uniqueIndex("deals_shop_code_unique").on(table.shopId, table.code),
    check(
      "deals_discount_range",
      sql`${table.discountPercent} is null or (${table.tripId} is null and ${table.discountPercent} between ${sql.raw(String(PROMO_DISCOUNT_MIN))} and ${sql.raw(String(PROMO_DISCOUNT_MAX))}) or (${table.tripId} is not null and ${table.discountPercent} between ${sql.raw(String(LAST_MINUTE_DISCOUNT_MIN))} and ${sql.raw(String(LAST_MINUTE_DISCOUNT_MAX))})`,
    ),
    check(
      "deals_discount_amount_positive",
      sql`${table.discountAmountCents} is null or ${table.discountAmountCents} > 0`,
    ),
    check(
      "deals_one_discount",
      sql`(${table.discountPercent} is null) <> (${table.discountAmountCents} is null)`,
    ),
    check(
      "deals_max_redemptions_positive",
      sql`${table.maxRedemptions} is null or ${table.maxRedemptions} > 0`,
    ),
    check(
      "deals_window",
      sql`${table.startsAt} is null or ${table.expiresAt} is null or ${table.startsAt} < ${table.expiresAt}`,
    ),
    // A last-minute deal ends at its departure and is never switched off: the
    // shop stops it by switching the last-minute list off (the Features page).
    check(
      "deals_trip_shape",
      sql`${table.tripId} is null or (${table.expiresAt} is not null and ${table.maxRedemptions} is not null and ${table.startsAt} is null and ${table.status} <> 'disabled' and ${table.scope} = 'all' and ${table.description} is null)`,
    ),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    uniqueIndex("deals_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **What a shop sells as "ten dives"**: the unit is a dive, never an amount
 * (ADR 20260822-a-package-is-entitlements-not-money).
 */
export const divePackages = pgTable(
  "dive_packages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    name: text("name").notNull(),
    diveCount: integer("dive_count").notNull(),
    /** In the shop's own currency's minor units, like every other price here. */
    priceCents: integer("price_cents").notNull(),
    /** Resolved against the departure at booking time. */
    scope: divePackageScope("scope").notNull().default("fun_dives"),
    /** Inclusive calendar end date; null means the package never lapses. */
    validUntil: date("valid_until"),
    /** Soft-deleted; the entitlements that reference it outlive it. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdByPersonId: uuid("created_by_person_id"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("dive_packages_shop_idx")
      .on(table.shopId, table.createdAt)
      .where(sql`${table.deletedAt} is null`),
    check("dive_packages_dive_count_positive", sql`${table.diveCount} > 0`),
    check("dive_packages_price_positive", sql`${table.priceCents} > 0`),
    sameShopKey(table.shopId, table.createdByPersonId, peopleWithRemoved),
    uniqueIndex("dive_packages_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/**
 * **One prepaid dive not yet taken** (ADR 20260822-a-package-is-entitlements-not-money). Rows,
 * not a counter, so a cancellation unlinks exactly what it took and never credits an amount.
 */
export const divePackageEntitlements = pgTable(
  "dive_package_entitlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    packageId: uuid("package_id").notNull(),
    personId: uuid("person_id").notNull(),
    /** Shared by every entitlement from one purchase, so a whole package can be refunded. */
    orderId: uuid("order_id").notNull(),
    /** Null means unused; a two-tank departure consumes two rows. */
    bookingId: uuid("booking_id"),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /**
     * Stamped from the package's `validUntil` at purchase, so a later product edit cannot shorten
     * a package already bought. Null never lapses.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    // The hot read: "how many dives does this diver have left?"
    index("dive_package_entitlements_person_idx")
      .on(table.shopId, table.personId)
      .where(sql`${table.consumedAt} is null`),
    index("dive_package_entitlements_order_idx").on(table.orderId),
    index("dive_package_entitlements_booking_idx").on(table.bookingId),
    // A consumed row carries both `bookingId` and `consumedAt`; an unused one neither.
    check(
      "dive_package_entitlements_consumption_paired",
      sql`(${table.bookingId} is null) = (${table.consumedAt} is null)`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.personId, peopleWithRemoved),
    sameShopKey(table.shopId, table.orderId, orders),
    sameShopKey(table.shopId, table.packageId, divePackages),
  ],
);

/**
 * A booking's current payment state. deposit_paid, paid, and waived clear the
 * "ready to board" payment gate; unpaid and refunded do not (readiness.ts).
 */
export const paymentStatus = pgEnum("payment_status", [
  "unpaid",
  "deposit_paid",
  "paid",
  "waived",
  /**
   * Part refunded: `amount_cents` is what the shop still holds. Clears the boarding gate
   * (`PAYMENT_CLEARED`), so a shop that hands back half cannot strand the diver.
   */
  "partly_refunded",
  "refunded",
]);

/**
 * How money a staffer marked by hand changed hands; set only on a manual mark.
 */
export const manualPaymentMethod = pgEnum("manual_payment_method", ["cash", "card", "other"]);

/**
 * What caused one booking payment transition (ADR 20260731-domain-layer-copy-leaks).
 * `manual_mark` is the fallback for an unannotated write.
 */
export const paymentEventOperation = pgEnum("payment_event_operation", [
  /** Staff set the status by hand (roster payment control, diver record). */
  "manual_mark",
  /** A Stripe Checkout session settled and cascaded onto its covered bookings. */
  "checkout_settled",
  /** A Stripe invoice (staff order) reported paid. */
  "order_settled",
  /** One or more prepaid package tanks covered a booking. */
  "package_consumed",
  /** A cancellation returned prepaid package tanks to the diver. */
  "package_released",
  "trip_credit_redeemed",
  "trip_credit_released",
  "trip_credit_reopened",
  /** A staff order was refunded through Stripe. */
  "order_refunded",
  /** The automated cancellation-window refund reversed a Stripe capture. */
  "cancellation_refund",
  /**
   * The shop cancelled the departure and the capture was reversed unconditionally, unlike
   * `cancellation_refund`'s window (ADR 20260813-shop-cancellation-refunds-itself).
   */
  "shop_cancellation_refund",
  /**
   * A refund made outside DiveDay, reported by `charge.refunded`
   * (ADR 20261009-stripe-reversals-reach-diveday).
   */
  "stripe_dashboard_refund",
  /**
   * A refund Stripe accepted then reported `failed` or `canceled` (`charge.refund.updated`):
   * the seat goes back to what it was before it.
   */
  "refund_failed",
]);

/**
 * A booking's money as append-only transitions (ADR 20260803-booking-payment-events): the
 * newest row by `seq` is the state, folded by `booking_payments`; a refund appends a row.
 *
 * Why, at length: `docs/engineering/code-notes/db-schema-payments.md`, "bookingPaymentEvents".
 */
export const bookingPaymentEvents = pgTable(
  "booking_payment_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * The fold's tie-break after `occurred_at`: two writes can share an app-clock instant.
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    /** Cascades from both parents, so the demo reaper never names it. */
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    bookingId: uuid("booking_id").notNull(),
    status: paymentStatus("status").notNull(),
    /** Null means the booking's first-ever payment entry. */
    previousStatus: paymentStatus("previous_status"),
    /**
     * What the shop holds after this transition, in `currency`'s minor unit. Null means no
     * amount was stated, which is not zero.
     */
    amountCents: integer("amount_cents"),
    /** Retained money received outside Stripe, separate from the original capture pointer. */
    manualHeldCents: integer("manual_held_cents").notNull().default(0),
    /**
     * ISO 4217, lowercase. No default: a guessed currency is not evidence (ADR 20260731-shop-currency).
     */
    currency: currencyCode("currency").notNull(),
    /** Provider that moved the money, e.g. "stripe"; null for a manual mark. */
    provider: text("provider"),
    /** The provider object this transition points at (session, invoice, refund). */
    providerRef: text("provider_ref"),
    operation: paymentEventOperation("operation").notNull(),
    note: text("note"),
    /**
     * Set by a staffer's manual mark that took money; null on provider writes.
     */
    method: manualPaymentMethod("method"),
    /** The staffer whose manual mark made this transition; null for a provider write. */
    recordedByPersonId: uuid("recorded_by_person_id").references(() => peopleWithRemoved.id, {
      onDelete: "set null",
    }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    ...inShopCurrency(table.shopId, table.currency, shops),
    /**
     * Backs the `booking_payments` fold; shop-first so the tenant predicate is index-served.
     */
    index("booking_payment_events_shop_booking_newest_idx").on(
      table.shopId,
      table.bookingId,
      table.occurredAt,
      table.seq,
    ),
    check(
      "booking_payment_events_manual_held_check",
      sql`${table.manualHeldCents} >= 0 and (${table.amountCents} is null or ${table.manualHeldCents} <= ${table.amountCents})`,
    ),
    check(
      "booking_payment_events_amount_nonnegative",
      sql`${table.amountCents} is null or ${table.amountCents} >= 0`,
    ),
    check(
      "booking_payment_events_stripe_capture_evidence",
      sql`${table.provider} is distinct from 'stripe' or ${table.status} not in ('deposit_paid', 'paid', 'partly_refunded') or (${table.amountCents} is not null and ${table.providerRef} is not null)`,
    ),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.bookingId, bookings, { onDelete: "cascade" }),
  ],
);

/**
 * A booking's current payment state: the newest `booking_payment_events` row per booking, by
 * `occurred_at` then `seq`. A view, so nothing writes it; no entries reads as unpaid.
 * `distinct on (shop_id, booking_id)` so a `shop_id` predicate pushes down into the fold.
 */
export const bookingPayments = pgView("booking_payments", {
  id: uuid("id").notNull(),
  shopId: uuid("shop_id").notNull(),
  bookingId: uuid("booking_id").notNull(),
  status: paymentStatus("status").notNull(),
  amountCents: integer("amount_cents"),
  currency: currencyCode("currency").notNull(),
  provider: text("provider"),
  providerRef: text("provider_ref"),
  note: text("note"),
  method: manualPaymentMethod("method"),
  recordedByPersonId: uuid("recorded_by_person_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  manualHeldCents: integer("manual_held_cents").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
}).as(
  sql`select distinct on (shop_id, booking_id) id, shop_id, booking_id, status, amount_cents, currency, provider, provider_ref, note, method, recorded_by_person_id, occurred_at as updated_at, created_at, manual_held_cents from booking_payment_events order by shop_id, booking_id, occurred_at desc, seq desc`,
);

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
    /** Tax included in Stripe's total, retained separately for reporting and display. */
    taxCents: integer("tax_cents").notNull().default(0),
    /** Separately recorded gratuity included in the received total; excluded from fees. */
    tipCents: integer("tip_cents").notNull().default(0),
    /** Immutable original split for a locally recorded receipt, including zero-basis sales. */
    counterReceipt: jsonb("counter_receipt").$type<{
      taxCents: number;
      taxKnown: boolean;
      tipCents: number;
      passThroughCents: number;
      reference: string | null;
    }>(),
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

/**
 * **A dive package bought for someone else** (ADR 20260822-a-package-is-entitlements-not-money).
 * The buyer is the order's `person_id`; the dives go to `recipient_person_id` when paid.
 * `send_on` is the shop-local date the gift mail goes out; a refund before then sends none.
 */
export const packageGifts = pgTable(
  "package_gifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    orderId: uuid("order_id").notNull(),
    recipientPersonId: uuid("person_id").notNull(),
    sendOn: date("send_on").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("package_gifts_order_unique").on(table.orderId),
    // Person first, like every people FK (`people-fk-indexes.test.ts`).
    index("package_gifts_person_idx").on(table.recipientPersonId),
    // The shop tick's read: gifts still to send.
    index("package_gifts_unsent_idx").on(table.sendOn).where(sql`${table.sentAt} is null`),
    sameShopKey(table.shopId, table.recipientPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.orderId, orders),
  ],
);

export type PackageGift = typeof packageGifts.$inferSelect;

/**
 * A hosted Stripe Checkout attempt for a public booking or party (20260721-checkout-at-booking).
 * `completed` is set only from Stripe's own evidence, never a return-URL claim.
 */
export const checkoutStatus = pgEnum("checkout_status", ["pending", "completed", "expired"]);

/**
 * `fare` settles the covered bookings; `tip` is one booking's post-trip tip and settles only
 * the checkout itself (ADR 20260726-post-trip-tipping).
 */
export const checkoutPurpose = pgEnum("checkout_purpose", ["fare", "tip"]);

export const checkoutsOfEitherPurpose = pgTable(
  "booking_checkouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id").notNull(),
    status: checkoutStatus("status").notNull().default("pending"),
    /** See `checkoutPurpose`: only a `fare` completion settles a seat. */
    purpose: checkoutPurpose("purpose").notNull().default("fare"),
    stripeAccountId: text("stripe_account_id").notNull(),
    stripeSessionId: text("stripe_session_id").notNull(),
    /**
     * The `cus_…` Stripe created for this session; null means none was created
     * (`customer_creation: "if_required"`), so erasure raises a real obligation
     * (ADR 20260803-processor-erasure-obligations). Excluded from the shop export.
     */
    stripeCustomerId: text("stripe_customer_id"),
    /** Stripe's hosted payment page; shown again as the recovery link while the session is open. */
    checkoutUrl: text("checkout_url"),
    /**
     * The email Stripe received at checkout creation: for a party, the submitter. The source of
     * truth for abandoned-cart recovery (ADR 20260726-abandoned-checkout-recovery).
     */
    customerEmail: text("customer_email"),
    /** Set once a recovery email has gone out, so a re-run of the recovery scan never double-sends. */
    abandonedRecoverySentAt: timestamp("abandoned_recovery_sent_at", { withTimezone: true }),
    /**
     * The deal handed to Stripe on this attempt; a completed checkout carrying it is one
     * redemption (ADR 20261102-a-redemption-is-a-completed-checkout).
     */
    dealId: uuid("deal_id"),
    /**
     * The code the diver typed, snapshotted so a later edit cannot rewrite the quote.
     */
    promoCode: text("promo_code"),
    /**
     * Percent off as applied when the session was created, so the discount is reconstructible
     * without Stripe. A single percent covers the whole session, gear lines included.
     */
    appliedDiscountPercent: integer("applied_discount_percent"),
    /**
     * The fixed-amount counterpart, already capped at the discountable lines. At most one of the
     * two is set.
     */
    appliedDiscountCents: integer("applied_discount_cents"),
    /**
     * What this session's promotion took off the asked total, in minor units, whichever way
     * Stripe was told; the reports read this figure. Null: no promotion.
     */
    discountOffCents: integer("discount_off_cents"),
    currency: currencyCode("currency").notNull(),
    /** Snapshot, so a later trip re-price never rewrites what was asked. */
    amountPerDiverCents: integer("amount_per_diver_cents").notNull(),
    totalCents: integer("total_cents").notNull(),
    passThroughCents: integer("pass_through_cents").notNull().default(0),
    taxEnabled: boolean("tax_enabled").notNull().default(false),
    /** Null while Stripe has reported no tax. */
    taxCents: integer("tax_cents"),
    /**
     * What settled, as Stripe reported (`amount_total`); `totalCents` is what was asked. The only
     * figure a refund or revenue report treats as received. Null: callers fall back to the asked
     * amounts, never zero.
     */
    settledTotalCents: integer("settled_total_cents"),
    /** Settlement evidence is incomplete or contradicts the quote; billing must wait. */
    collectionNeedsReview: boolean("collection_needs_review").notNull().default(false),
    /**
     * The amount charged is a deposit, so completion settles to `deposit_paid`, not `paid`.
     */
    isDeposit: boolean("is_deposit").notNull().default(false),
    /** Kept so the UI can be honest about a dead link. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /**
     * When Stripe reported the async payment failed (`checkout.session.async_payment_failed`);
     * `status` moves to `expired`, and this column tells a bounced payment from a timeout
     * (ADR 20260803-async-payment-failed). Null does not mean the payment succeeded.
     */
    asyncPaymentFailedAt: timestamp("async_payment_failed_at", { withTimezone: true }),
    /**
     * The handle `charge.refunded` and `charge.dispute.*` carry back
     * (ADR 20261009-stripe-reversals-reach-diveday).
     */
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    /**
     * Minor units reversed so far by every path, compared against Stripe's cumulative
     * `amount_refunded` so DiveDay's own refund is never counted twice when its webhook arrives.
     */
    refundedCents: integer("refunded_cents").notNull().default(0),
    /**
     * When Stripe reported this session paid after DiveDay closed it: the checkout stays `expired`
     * and no seat is marked paid. `paid_after_close_cents` is owed back until `refunded_cents`
     * reaches it.
     */
    paidAfterCloseAt: timestamp("paid_after_close_at", { withTimezone: true }),
    paidAfterCloseCents: integer("paid_after_close_cents"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    ...inShopCurrency(table.shopId, table.currency, shops),
    uniqueIndex("booking_checkouts_stripe_session_unique").on(table.stripeSessionId),
    check(
      "booking_checkouts_paid_after_close_pair",
      sql`(${table.paidAfterCloseAt} is null) = (${table.paidAfterCloseCents} is null)`,
    ),
    check(
      "booking_checkouts_paid_after_close_nonnegative",
      sql`${table.paidAfterCloseCents} is null or ${table.paidAfterCloseCents} >= 0`,
    ),
    index("booking_checkouts_stripe_payment_intent_idx").on(table.stripePaymentIntentId),
    check("booking_checkouts_refunded_nonnegative", sql`${table.refundedCents} >= 0`),
    checkoutCompletedStamped(table),
    index("booking_checkouts_shop_trip_idx").on(table.shopId, table.tripId),
    check("booking_checkouts_amount_per_diver_nonnegative", sql`${table.amountPerDiverCents} >= 0`),
    check("booking_checkouts_total_nonnegative", sql`${table.totalCents} >= 0`),
    check("booking_checkouts_pass_through_nonnegative", sql`${table.passThroughCents} >= 0`),
    check(
      "booking_checkouts_settled_total_nonnegative",
      sql`${table.settledTotalCents} is null or ${table.settledTotalCents} >= 0`,
    ),
    check(
      "booking_checkouts_tax_nonnegative",
      sql`${table.taxCents} is null or ${table.taxCents} >= 0`,
    ),
    // Bounded so a corrupt value cannot reconstruct a larger total than was asked.
    check(
      "booking_checkouts_applied_discount_range",
      sql`${table.appliedDiscountPercent} is null or ${table.appliedDiscountPercent} between 1 and 100`,
    ),
    check(
      "booking_checkouts_applied_discount_cents_positive",
      sql`${table.appliedDiscountCents} is null or ${table.appliedDiscountCents} > 0`,
    ),
    check(
      "booking_checkouts_discount_off_positive",
      sql`${table.discountOffCents} is null or ${table.discountOffCents} > 0`,
    ),
    check(
      "booking_checkouts_single_discount_snapshot",
      sql`${table.appliedDiscountPercent} is null or ${table.appliedDiscountCents} is null`,
    ),
    // A tip has no deposit, promotion, discount or tax (ADR 20260726-post-trip-tipping).
    check(
      "booking_checkouts_tip_shape",
      sql`${table.purpose} <> 'tip' or (not ${table.isDeposit} and ${table.dealId} is null and ${table.appliedDiscountPercent} is null and ${table.appliedDiscountCents} is null and ${table.discountOffCents} is null and not ${table.taxEnabled} and ${table.passThroughCents} = 0)`,
    ),
    // The recovery scan's exact predicate (ADR 20260726-abandoned-checkout-recovery).
    index("booking_checkouts_recovery_scan_idx")
      .on(table.createdAt)
      .where(sql`${table.status} = 'pending' and ${table.abandonedRecoverySentAt} is null`),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.dealId, deals),
    uniqueIndex("booking_checkouts_shop_id_id_unique").on(table.shopId, table.id),
  ],
);

/** The bookings one checkout pays for — a party checkout covers several. */
export const checkoutBookingsOfEitherPurpose = pgTable(
  "booking_checkout_bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    checkoutId: uuid("checkout_id").notNull(),
    bookingId: uuid("booking_id").notNull(),
    /** Trip-fee share after package coverage. */
    tripCents: integer("trip_cents"),
    /** Allocated pass-through fee, excluded from revenue. */
    passThroughCents: integer("pass_through_cents").notNull().default(0),
    gearCents: integer("gear_cents").notNull().default(0),
    /** Allocated share of the checkout's Stripe-reported tax. */
    taxCents: integer("tax_cents").notNull().default(0),
  },
  (table) => [
    uniqueIndex("booking_checkout_bookings_checkout_booking_unique").on(
      table.checkoutId,
      table.bookingId,
    ),
    index("booking_checkout_bookings_booking_idx").on(table.bookingId),
    check("booking_checkout_bookings_gear_cents_nonnegative", sql`${table.gearCents} >= 0`),
    check(
      "booking_checkout_bookings_pass_through_nonnegative",
      sql`${table.passThroughCents} >= 0`,
    ),
    check("booking_checkout_bookings_tax_cents_nonnegative", sql`${table.taxCents} >= 0`),
    check(
      "booking_checkout_bookings_trip_cents_nonnegative",
      sql`${table.tripCents} is null or ${table.tripCents} >= 0`,
    ),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.checkoutId, checkoutsOfEitherPurpose),
  ],
);

export const fareCheckouts = pgView("fare_checkouts").as((qb) =>
  qb.select().from(checkoutsOfEitherPurpose).where(eq(checkoutsOfEitherPurpose.purpose, "fare")),
);

export const tipCheckouts = pgView("tip_checkouts").as((qb) =>
  qb.select().from(checkoutsOfEitherPurpose).where(eq(checkoutsOfEitherPurpose.purpose, "tip")),
);

/**
 * A card dispute on a charge DiveDay took, one row per Stripe dispute
 * (ADR 20261009-stripe-reversals-reach-diveday). Exactly one of `order_id`/`checkout_id` is
 * set. Never moves money; a lost dispute writes its own reversal (`reversed_at`).
 */
export const paymentDisputes = pgTable(
  "payment_disputes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    stripeAccountId: text("stripe_account_id").notNull(),
    stripeDisputeId: text("stripe_dispute_id").notNull(),
    stripePaymentIntentId: text("stripe_payment_intent_id").notNull(),
    orderId: uuid("order_id"),
    checkoutId: uuid("checkout_id"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    /** Stripe's own reason code (`fraudulent`, `product_not_received`, …), verbatim. */
    reason: text("reason"),
    /** Stripe's own status code (`needs_response`, `under_review`, `won`, …), verbatim. */
    status: text("status").notNull(),
    /** When Stripe stops accepting evidence. Null when Stripe names no deadline. */
    evidenceDueBy: timestamp("evidence_due_by", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /**
     * When the dispute closed `lost`; set once and never moved, so a replayed close writes no
     * second reversal.
     */
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    /**
     * The `created` time of the newest event applied; Stripe does not promise order.
     */
    lastEventAt: timestamp("last_event_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("payment_disputes_stripe_dispute_unique").on(table.stripeDisputeId),
    index("payment_disputes_shop_open_idx")
      .on(table.shopId, table.evidenceDueBy)
      .where(sql`${table.closedAt} is null`),
    index("payment_disputes_shop_order_idx").on(table.shopId, table.orderId),
    check("payment_disputes_amount_nonnegative", sql`${table.amountCents} >= 0`),
    check(
      "payment_disputes_one_target",
      sql`(${table.orderId} is null) <> (${table.checkoutId} is null)`,
    ),
    sameShopKey(table.shopId, table.checkoutId, checkoutsOfEitherPurpose),
    sameShopKey(table.shopId, table.orderId, orders),
  ],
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

/**
 * A refund Stripe accepted then reported failed or canceled (`charge.refund.updated`): the
 * recorded refund is reversed in the same transaction and the diver is owed it until
 * `refunded_cents` is back at `owed_until_refunded_cents`. Nothing re-issues it automatically.
 */
export const stripeRefundFailures = pgTable(
  "stripe_refund_failures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    stripeAccountId: text("stripe_account_id").notNull(),
    stripeRefundId: text("stripe_refund_id").notNull(),
    orderId: uuid("order_id"),
    checkoutId: uuid("checkout_id"),
    /** The seat whose payment row went back to its state before the refund, when one did. */
    bookingId: uuid("booking_id"),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    /** Stripe's refund status, verbatim: `failed` or `canceled`. */
    refundStatus: text("refund_status").notNull(),
    /** Stripe's `failure_reason` (`expired_or_canceled_card`, …) when it gives one, narrowed to its documented codes (`refundFailureReasonOf`). */
    failureReason: text("failure_reason"),
    owedUntilRefundedCents: integer("owed_until_refunded_cents").notNull(),
    failedAt: timestamp("failed_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("stripe_refund_failures_refund_unique").on(table.stripeRefundId),
    index("stripe_refund_failures_shop_idx").on(table.shopId, table.failedAt),
    check("stripe_refund_failures_amount_nonnegative", sql`${table.amountCents} >= 0`),
    check(
      "stripe_refund_failures_one_target",
      sql`(${table.orderId} is null) <> (${table.checkoutId} is null)`,
    ),
    check("stripe_refund_failures_status", sql`${table.refundStatus} in ('failed', 'canceled')`),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.checkoutId, checkoutsOfEitherPurpose),
    sameShopKey(table.shopId, table.orderId, orders),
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

export const paymentOperationKind = pgEnum("payment_operation_kind", [
  "checkout_session",
  "invoice",
  "refund",
]);

/**
 * `started` is committed before the Stripe call, so a crash leaves evidence; a row still
 * `started` past a short window is indeterminate (`listUnfinished`).
 */
export const paymentOperationStatus = pgEnum("payment_operation_status", [
  "started",
  "succeeded",
  "failed",
]);

/**
 * One row per attempted Stripe side effect, written before the call. `id` is the idempotency
 * key material (`idempotencyKeyFor`), so a retry converges on one Stripe object. Exactly one
 * of `tripId`/`bookingId`/`orderId`/`checkoutId` is set, matching `kind`.
 */
export const paymentOperationIntents = pgTable(
  "payment_operation_intents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    kind: paymentOperationKind("kind").notNull(),
    status: paymentOperationStatus("status").notNull().default("started"),
    tripId: uuid("trip_id"),
    /**
     * An invoice intent that settles a booking (null for a booking-less order), or a checkout
     * refund, which works by booking id.
     */
    bookingId: uuid("booking_id"),
    orderId: uuid("order_id"),
    /** A refund against a whole checkout: an unmatched Stripe reversal or paid-after-close money. */
    checkoutId: uuid("checkout_id"),
    /**
     * The capped discount this attempt spends, written under the promo's advisory lock: a
     * `started` intent is a reservation, so two attempts at a last use cannot both reach Stripe.
     */
    dealId: uuid("deal_id"),
    stripeObjectId: text("stripe_object_id"),
    /**
     * A parked unattributed reversal's unmatched money; staff match it to seats and it
     * resolves at zero.
     */
    amountCents: integer("amount_cents"),
    errorMessage: text("error_message"),
    startedAt: appNowTimestamp("started_at").notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    markedHandledByPersonId: uuid("marked_handled_by_person_id"),
  },
  (table) => [
    index("payment_operation_intents_shop_status_idx").on(table.shopId, table.status),
    // A Stripe object back to its intent; partial, as an intent that never reached Stripe has none.
    index("payment_operation_intents_stripe_object_idx")
      .on(table.stripeObjectId)
      .where(sql`${table.stripeObjectId} is not null`),
    index("payment_operation_intents_booking_idx")
      .on(table.bookingId)
      .where(sql`${table.bookingId} is not null`),
    index("payment_operation_intents_order_idx")
      .on(table.orderId)
      .where(sql`${table.orderId} is not null`),
    // The stale-intent sweep runs cross-shop on every checkout click; `started` is a tiny slice.
    index("payment_operation_intents_stale_scan_idx")
      .on(table.kind, table.startedAt)
      .where(sql`${table.status} = 'started'`),
    check(
      "payment_operation_intents_amount_nonnegative",
      sql`${table.amountCents} is null or ${table.amountCents} >= 0`,
    ),
    sameShopKey(table.shopId, table.tripId, tripsWithDeleted),
    sameShopKey(table.shopId, table.bookingId, bookings),
    sameShopKey(table.shopId, table.checkoutId, checkoutsOfEitherPurpose),
    sameShopKey(table.shopId, table.dealId, deals),
    sameShopKey(table.shopId, table.orderId, orders),
    sameShopKey(table.shopId, table.markedHandledByPersonId, peopleWithRemoved),
  ],
);

export type BookingPayment = typeof bookingPayments.$inferSelect;

export type PaymentStatus = (typeof paymentStatus.enumValues)[number];

export type PaymentEventOperation = (typeof paymentEventOperation.enumValues)[number];
export type ManualPaymentMethod = (typeof manualPaymentMethod.enumValues)[number];

export type ShopStripeAccount = typeof shopStripeAccounts.$inferSelect;

export type Order = typeof orders.$inferSelect;

export type OrderStatus = (typeof orderStatus.enumValues)[number];
export type OrderCollection = (typeof orderCollection.enumValues)[number];

export type OrderLineItemKind = (typeof orderLineItemKind.enumValues)[number];

export type BookingCheckout = typeof checkoutsOfEitherPurpose.$inferSelect;

export type PaymentDispute = typeof paymentDisputes.$inferSelect;
export type StripePayout = typeof stripePayouts.$inferSelect;

export type Deal = typeof deals.$inferSelect;
export type DealStatus = (typeof dealStatus.enumValues)[number];

export type PaymentOperationIntent = typeof paymentOperationIntents.$inferSelect;

export type PaymentOperationKind = (typeof paymentOperationKind.enumValues)[number];
