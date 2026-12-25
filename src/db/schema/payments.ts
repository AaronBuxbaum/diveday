import { eq, sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  pgView,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { MANUAL_PAYMENT_METHODS } from "@/lib/money/payment-marks";
import { bookings } from "./bookings";
import { appNowTimestamp, sameShopKey } from "./columns";
import { peopleWithRemoved, shops } from "./core";
import { currencyCode, inShopCurrency } from "./currency";
import { deals } from "./deals";
import { emailCheck } from "./email-check";
import { checkoutCompletedStamped } from "./order-lifecycle";
import { orders } from "./orders";
import { paymentEventChecks, seatSourceColumns } from "./seat-source";
import { tripsWithDeleted } from "./trips";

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
export const manualPaymentMethod = pgEnum("manual_payment_method", MANUAL_PAYMENT_METHODS);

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
    /**
     * ISO 4217, lowercase. No default: a guessed currency is not evidence (ADR 20260731-shop-currency).
     */
    currency: currencyCode("currency").notNull(),
    /** Provider that moved the money, e.g. "stripe"; null for a manual mark. */
    provider: text("provider"),
    /** The provider object this transition points at (session, invoice, refund). */
    providerRef: text("provider_ref"),
    operation: paymentEventOperation("operation").notNull(),
    ...seatSourceColumns(),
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
    ...paymentEventChecks(table),
    sameShopKey(table.shopId, table.recordedByPersonId, peopleWithRemoved),
    sameShopKey(table.shopId, table.bookingId, bookings, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.checkoutId, checkoutsOfEitherPurpose, { onDelete: "cascade" }),
    sameShopKey(table.shopId, table.orderId, orders, { onDelete: "cascade" }),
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  handHeldCents: integer("hand_held_cents").notNull(),
  alsoByHand: boolean("also_by_hand").notNull(),
}).as(
  sql`select id, shop_id, booking_id, status, amount_cents, currency, provider, provider_ref, note, method, recorded_by_person_id, updated_at, created_at, hand_held_cents, coalesce(provider is not null and (hand_held_cents > 0 or (operation = 'manual_mark' and source_kind in ('hand', 'decision') and (provider = 'stripe' or status not in ('paid', 'deposit_paid')))), false) as also_by_hand from (select newest.*, coalesce((select hand.source_held_cents from booking_payment_events hand where hand.shop_id = newest.shop_id and hand.booking_id = newest.booking_id and hand.source_kind in ('hand', 'decision') order by hand.occurred_at desc, hand.seq desc limit 1), 0) as hand_held_cents from (select distinct on (shop_id, booking_id) id, shop_id, booking_id, status, amount_cents, currency, provider, provider_ref, note, method, recorded_by_person_id, occurred_at as updated_at, created_at, operation, source_kind from booking_payment_events order by shop_id, booking_id, occurred_at desc, seq desc) newest) seat`,
);

/**
 * A hosted Stripe Checkout attempt for a public booking or party (20260721-checkout-at-booking).
 * `completed` is set only from Stripe's own evidence, never a return-URL claim.
 */
export const checkoutStatus = pgEnum("checkout_status", ["pending", "completed", "expired"]);
export type CheckoutStatus = (typeof checkoutStatus.enumValues)[number];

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
    /** What the promotion took off the asked total, as the reports read it; null with no promotion. */
    discountOffCents: integer("discount_off_cents"),
    currency: currencyCode("currency").notNull(),
    /** Snapshot, so a later trip re-price never rewrites what was asked. */
    amountPerDiverCents: integer("amount_per_diver_cents").notNull(),
    totalCents: integer("total_cents").notNull(),
    passThroughCents: integer("pass_through_cents").notNull().default(0),
    taxEnabled: boolean("tax_enabled").notNull().default(false),
    taxInclusive: boolean("tax_inclusive").notNull().default(false),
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
    emailCheck("booking_checkouts_customer_email_canonical", table.customerEmail),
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

export type BookingCheckout = typeof checkoutsOfEitherPurpose.$inferSelect;

export type PaymentDispute = typeof paymentDisputes.$inferSelect;
export type PaymentOperationIntent = typeof paymentOperationIntents.$inferSelect;

export type PaymentOperationKind = (typeof paymentOperationKind.enumValues)[number];
