import { sql } from "drizzle-orm";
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
import { bookings } from "./bookings";
import { appNowTimestamp } from "./columns";
import { people, shops } from "./core";
import { trips } from "./trips";

/**
 * Money: promo codes and dive packages, booking payments and their events,
 * Stripe accounts, orders and line items, checkouts, tips, payment intents and
 * imported payment history.
 */

/** What a shop-wide promo code may be spent on; `all` is both. */
export const shopPromoScope = pgEnum("shop_promo_scope", ["all", "trips", "courses"]);

/**
 * Which departures a dive package covers. `fun_dives` excludes course sessions,
 * which is the ordinary shape — a shop sells cheap dives to a certified diver,
 * not cheap instruction (ADR 20260822-a-package-is-entitlements-not-money).
 */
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
 * **A deal: one discount a shop mints on its own Stripe account.** Two kinds
 * share the row, told apart by `trip_id` (ADR 20261103-a-deal-is-one-row,
 * issue #2720):
 *
 * - **A shop-wide code** (`trip_id` null): staff-authored, with a scope, an
 *   optional window and an optional cap (docs ADR 20260729-shop-promo-codes).
 * - **A last-minute deal** (`trip_id` set): one blast to the last-minute list
 *   for one departure, its code generated, expiring at departure, capped at the
 *   seats open when it went out (docs ADR 20260727-last-minute-fill-promos).
 *   A trip may have several; staff re-send at a steeper discount.
 *
 * Same Stripe-native mechanism for both: DiveDay mints a Coupon +
 * PromotionCode and hands the resolved `promo_...` id to Checkout, so Stripe
 * enforces expiry and caps while the row keeps what the shop configured. A
 * redemption is a completed checkout carrying `deal_id`
 * (ADR 20261102-a-redemption-is-a-completed-checkout).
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
     * Normalized upper-case: what a diver types. Staff choose a shop-wide code
     * (`normalizePromoCode`, src/lib/money/promo-codes.ts); a last-minute deal's is
     * generated, e.g. "SAVE50-A1B2C3". Unique per shop across both kinds, as
     * Stripe holds it on one account.
     */
    code: text("code").notNull(),
    /** Staff's own note about what a shop-wide code is for; never shown to a diver. */
    description: text("description"),
    /**
     * Percent off, or null for a fixed-amount deal. Exactly one of this and
     * `discountAmountCents` is set (`deals_one_discount`).
     */
    discountPercent: integer("discount_percent"),
    /**
     * A fixed amount off, in the shop currency's minor units — "$20 off". Taken
     * once off the whole checkout it is applied to, however many divers that
     * checkout seats, and never below zero: Stripe's own `amount_off` coupon
     * stops at the session total (`discountOffCents`, src/lib/money/promo-codes.ts).
     */
    discountAmountCents: integer("discount_amount_cents"),
    /** What a shop-wide code may be spent on. A last-minute deal covers its own trip and reads `all`. */
    scope: shopPromoScope("scope").notNull().default("all"),
    status: dealStatus("status").notNull().default("pending"),
    /** Null means "live now". A last-minute deal is live from the moment it is sent. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    /**
     * Null means the shop set no end date. A last-minute deal always has one:
     * pinned to the departure at creation, so a later reschedule does not move it.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /**
     * Null is unlimited. Stripe enforces the cap at checkout; this is the
     * shop's stated intent. A last-minute deal stores the cap Stripe was given:
     * the departure's open seats when it went out, so the checkout can hold the
     * same cap where Stripe cannot see it (a pass-through fee's one-off coupon).
     */
    maxRedemptions: integer("max_redemptions"),
    stripeCouponId: text("stripe_coupon_id"),
    stripePromotionCodeId: text("stripe_promotion_code_id"),
    /** How many last-minute-list entries a last-minute deal's email went to; 0 for a shop-wide code. */
    recipientCount: integer("recipient_count").notNull().default(0),
    createdByPersonId: uuid("created_by_person_id").references(() => people.id),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "deals_shop_trip_fk",
      columns: [table.shopId, table.tripId],
      foreignColumns: [trips.shopId, trips.id],
    }),
    index("deals_shop_created_idx").on(table.shopId, table.createdAt),
    index("deals_trip_created_idx")
      .on(table.tripId, table.createdAt)
      .where(sql`${table.tripId} is not null`),
    uniqueIndex("deals_shop_code_unique").on(table.shopId, table.code),
    // A shop-wide code takes 1..100 percent; a last-minute deal 5..90
    // (`LAST_MINUTE_DISCOUNT_*`, src/lib/money/last-minute-list.ts).
    check(
      "deals_discount_range",
      sql`${table.discountPercent} is null or (${table.tripId} is null and ${table.discountPercent} between 1 and 100) or (${table.tripId} is not null and ${table.discountPercent} between 5 and 90)`,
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
      sql`${table.tripId} is null or (${table.expiresAt} is not null and ${table.startsAt} is null and ${table.status} <> 'disabled' and ${table.scope} = 'all' and ${table.description} is null)`,
    ),
  ],
);

/**
 * **What a shop sells when it sells "ten dives".** The definition, not a
 * purchase — one row per product on the shop's price list
 * (ADR 20260822-a-package-is-entitlements-not-money).
 *
 * The unit is a **dive**, never an amount. A diver who buys ten dives for $900
 * and takes a $180 wreck charter has used one dive, not $90 of $900, and every
 * shop that sells packages sells them precisely so the diver stops thinking
 * about the per-dive price. A stored-value model reintroduces it, most sharply
 * on the expensive departure — which is why gift cards (stored value, and their
 * unclaimed-balance rules) are a different product and remain unscheduled.
 */
export const divePackages = pgTable(
  "dive_packages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    /** What the diver sees on the price list — "Ten-dive package". */
    name: text("name").notNull(),
    /** How many dives it buys. Unlimited is deliberately out of scope. */
    diveCount: integer("dive_count").notNull(),
    /** In the shop's own currency's minor units, like every other price here. */
    priceCents: integer("price_cents").notNull(),
    /**
     * Which departures it covers. `all` is every departure; `fun_dives` excludes
     * course sessions, which is the ordinary shape — a shop sells cheap dives to
     * a certified diver, not cheap instruction.
     *
     * Resolved against the departure at booking time, which is a read: what the
     * shop sold cannot depend on when the diver books.
     */
    scope: divePackageScope("scope").notNull().default("fun_dives"),
    /** Inclusive calendar end date; null means the package never lapses. */
    validUntil: date("valid_until"),
    /**
     * Soft-deleted like everything a user can delete
     * (ADR 20260820-every-delete-is-soft). Deleting a package the shop no longer
     * sells must never invalidate the dives someone already bought — the
     * entitlements below reference this row and outlive it.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdByPersonId: uuid("created_by_person_id").references(() => people.id),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    index("dive_packages_shop_idx")
      .on(table.shopId, table.createdAt)
      .where(sql`${table.deletedAt} is null`),
    check("dive_packages_dive_count_positive", sql`${table.diveCount} > 0`),
    check("dive_packages_price_positive", sql`${table.priceCents} > 0`),
  ],
);

/**
 * **One dive a diver has already paid for and not yet taken.** N rows per
 * purchase, one consumed per covered booking
 * (ADR 20260822-a-package-is-entitlements-not-money).
 *
 * Rows rather than a counter, for two facts a counter cannot hold: *which*
 * booking consumed *which* dive, and when. Without the first, a cancellation
 * cannot hand back precisely what it took; without the second, consumption-based
 * revenue recognition is not reportable at all — so a counter would decide the
 * ADR's open accounting question by accident, in the direction that is harder to
 * reverse.
 *
 * An entitlement is **consumed, never spent**: returning one on a cancellation
 * undoes a link rather than crediting an amount, so it cannot round, drift, or
 * give back more than it took.
 */
export const divePackageEntitlements = pgTable(
  "dive_package_entitlements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    packageId: uuid("package_id")
      .notNull()
      .references(() => divePackages.id),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id),
    /**
     * The order the diver paid on. Every entitlement from one purchase shares
     * it, which is what makes "refund the whole package" a question that can be
     * asked of the data.
     */
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    /**
     * The booking this dive was used on, and `consumedAt` beside it. Null means
     * unused. A two-tank departure consumes two rows, one per tank.
     */
    bookingId: uuid("booking_id").references(() => bookings.id),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    /**
     * When this dive stops being usable, resolved from the package's fixed
     * `validUntil` date at purchase. Null never lapses. Stamped per entitlement
     * rather than read back through the package, so a later edit to the product
     * cannot retroactively shorten a package somebody already bought.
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
    // A booking may consume one row per tank; the booking transaction is the
    // concurrency boundary, so this remains a lookup index rather than a
    // uniqueness constraint.
    index("dive_package_entitlements_booking_idx").on(table.bookingId),
    // Consumed and unconsumed are the only two shapes; a row carrying one half
    // of the pair is a bug that would read as "used by nobody" or "used at no
    // time", and both are worse than a refusal.
    check(
      "dive_package_entitlements_consumption_paired",
      sql`(${table.bookingId} is null) = (${table.consumedAt} is null)`,
    ),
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
   * Money came back but not all of it — the shop still holds some (issue
   * #699). `amount_cents` is what it still holds, on the same "what is
   * collected right now" basis a full refund already used when it wrote zero.
   *
   * **This clears the boarding gate.** It is in `PAYMENT_CLEARED`
   * (`src/lib/boarding/readiness.ts`) beside `deposit_paid` for the same reason: part
   * of the fare is real money, and a shop that hands back half after weather
   * cuts a boat short must not thereby make that diver unable to board.
   */
  "partly_refunded",
  "refunded",
]);

/**
 * How money a staffer marked by hand changed hands (batch 6 item 1, H-decision
 * on the roster's Paid mark). Only ever set on a manual mark: a provider's row
 * says what it is through `provider`. A code, never a sentence.
 */
export const manualPaymentMethod = pgEnum("manual_payment_method", ["cash", "card", "other"]);

/**
 * What caused one booking payment transition. A code, never a sentence —
 * the UI picks the words (docs ADR 20260731-domain-layer-copy-leaks).
 *
 * `manual_mark` is the fallback for an unannotated write, which is exactly
 * what such a write is: a staff member setting the status by hand from the
 * roster or the diver record. Every machine writer states its own operation.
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
   * The *shop* cancelled the departure — a weather blow-out or the
   * minimum-head-count sweep — and the capture was reversed unconditionally.
   * Deliberately distinct from `cancellation_refund`: that one is a diver
   * changing their mind inside a stated window, this one is the shop taking the
   * trip away, and only the first has a window that could have refused it
   * (ADR 20260813-shop-cancellation-refunds-itself).
   */
  "shop_cancellation_refund",
  /**
   * A refund somebody made **outside DiveDay** — in the shop's own Stripe
   * dashboard, say — reported by the `charge.refunded` webhook and recorded so
   * the seat, the order and Reports agree with Stripe
   * (ADR 20261009-stripe-reversals-reach-diveday).
   */
  "stripe_dashboard_refund",
  /**
   * A refund Stripe accepted and later reported `failed` or `canceled`
   * (`charge.refund.updated`, issue #2291): the money came back to the shop,
   * so the seat goes back to what it was before that refund.
   */
  "refund_failed",
]);

/**
 * A booking's money, as an append-only list of entries (DATA-M3, issue #2716,
 * ADR 20260803-booking-payment-events). Each row is one **transition** of the
 * booking's payment state; the newest row by `seq` *is* that state, and the
 * `booking_payments` view below is nothing but that fold. There is no second
 * copy to drift from it: a refund appends a row, it never overwrites the
 * capture it reverses.
 *
 * Shaped like the repo's other append-only trails (`roll_call_events`,
 * `activity_events`): nothing is ever updated or deleted in place (legal
 * erasure scrubbing `note` is the one exception), and a correction is a
 * further row rather than a rewrite. Written only by `setBookingPayment` in
 * src/db/money/payments.ts, under the per-booking lock.
 *
 * **Transitions, not writes.** A write that changes nothing material — a
 * replayed Stripe webhook re-running its self-healing cascade over an
 * already-settled booking — appends no row, so the list stays a readable
 * history instead of a delivery log.
 *
 * **Refusals are not here.** `setBookingPaymentIfNotFinal` swallowing a lesser
 * status over a refunded/waived row (or over a cancelled booking) appends
 * nothing; those refusals are reported as `payment.refused_*` log lines.
 */
export const bookingPaymentEvents = pgTable(
  "booking_payment_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * Write order, the fold's tie-break after `occurred_at`. The app clock
     * can give two writes in one transaction (or under a pinned
     * `DIVEDAY_CLOCK`) the same instant; `seq` cannot tie.
     */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    /**
     * `onDelete: "cascade"` on both parents: an entry describes exactly one
     * booking of exactly one shop and has no meaning once that booking is
     * gone, so the demo reaper's child-first lists never need to name it.
     */
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id, { onDelete: "cascade" }),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => bookings.id, { onDelete: "cascade" }),
    /** The state this transition moved the booking's payment *to*. */
    status: paymentStatus("status").notNull(),
    /**
     * The state it moved *from*. Null means this is the booking's first-ever
     * payment entry, not a transition out of `unpaid` that somebody recorded.
     */
    previousStatus: paymentStatus("previous_status"),
    /**
     * What the shop holds for this booking after this transition, in
     * `currency`'s minor unit. Null means no amount was stated — a waiver, or
     * a mark made without one — which is not the same as zero (a refund that
     * reversed nothing). A partial refund writes what is still held.
     */
    amountCents: integer("amount_cents"),
    /** Retained money received outside Stripe, separate from the original capture pointer. */
    manualHeldCents: integer("manual_held_cents").notNull().default(0),
    /**
     * ISO 4217, lowercase, copied from the mutation that caused this row.
     * No default on purpose: an amount whose currency was guessed is not
     * evidence (docs ADR 20260731-shop-currency), and every caller of
     * `setBookingPayment` already states it.
     */
    currency: text("currency").notNull(),
    /** Provider that moved the money, e.g. "stripe"; null for a manual mark. */
    provider: text("provider"),
    /** The provider object this transition points at (session, invoice, refund). */
    providerRef: text("provider_ref"),
    /** What caused it. See {@link paymentEventOperation}. */
    operation: paymentEventOperation("operation").notNull(),
    /** Whatever note the mutation carried; null when it carried none. */
    note: text("note"),
    /**
     * Cash, card on the shop's own terminal, or anything else — set by a
     * staffer's manual mark that took money, null on every provider write and
     * on a mark that recorded none (a write-off, or a status moved back).
     */
    method: manualPaymentMethod("method"),
    /** The staffer whose manual mark made this transition; null for a provider write. */
    recordedByPersonId: uuid("recorded_by_person_id").references(() => people.id, {
      onDelete: "set null",
    }),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    /**
     * Backs the `booking_payments` fold and `listBookingPaymentEvents`: one
     * booking's entries for one shop, newest first. Shop-scoped leading column
     * so the tenant predicate is index-served.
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
  ],
);

/**
 * A booking's current payment state: the newest `booking_payment_events` row
 * per booking, nothing else (issue #2716). A view, not a table, so it cannot
 * disagree with the entries it folds and nothing can write it; every write is
 * `setBookingPayment` appending an entry. `updated_at` is when that newest
 * transition happened. A booking with no entries has no row here, which every
 * reader already treats as unpaid.
 *
 * `distinct on (shop_id, booking_id)` rather than `(booking_id)` so a reader's
 * `shop_id` predicate pushes down into the fold and is served by
 * `booking_payment_events_shop_booking_newest_idx`. Newest is the latest
 * `occurred_at`, then the highest `seq`: entries written before `seq` existed
 * got theirs in storage order, so `seq` alone could not be trusted to rank
 * them.
 */
export const bookingPayments = pgView("booking_payments", {
  id: uuid("id").notNull(),
  shopId: uuid("shop_id").notNull(),
  bookingId: uuid("booking_id").notNull(),
  status: paymentStatus("status").notNull(),
  amountCents: integer("amount_cents"),
  currency: text("currency").notNull(),
  provider: text("provider"),
  providerRef: text("provider_ref"),
  note: text("note"),
  method: manualPaymentMethod("method"),
  recordedByPersonId: uuid("recorded_by_person_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  manualHeldCents: integer("manual_held_cents").notNull(),
  /** When the newest entry was written; kept so the old table's shape reads unchanged. */
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
}).as(
  sql`select distinct on (shop_id, booking_id) id, shop_id, booking_id, status, amount_cents, currency, provider, provider_ref, note, method, recorded_by_person_id, occurred_at as updated_at, created_at, manual_held_cents from booking_payment_events order by shop_id, booking_id, occurred_at desc, seq desc`,
);

/**
 * One connected Stripe account per shop (Connect, Standard — the shop's own
 * account, not a platform-controlled sub-account). Presence plus
 * `charges_enabled` is the sole readiness gate for creating an order; absence
 * or a disconnect fails closed to "not connected", never a silent retry.
 * See 20260719-stripe-connect-orders.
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
     * The connected account's own settlement currency (Stripe's
     * `default_currency`, e.g. "usd", "eur"), refreshed alongside the status
     * flags above. Defaults "usd" for a not-yet-refreshed row so every
     * existing caller keeps working unchanged. Consumers that show a diver a
     * currency symbol (recap tipping) or charge a card must read this instead
     * of a hardcoded "$"/"usd" (task 60) — full multi-currency support
     * elsewhere (orders, checkouts, invoicing) is still deferred (task 35).
     */
    defaultCurrency: text("default_currency").notNull().default("usd"),
    /**
     * When Stripe turned card payments off on an account that had them on
     * (`account.updated` with `charges_enabled` false), until it turns them
     * back on. Set by one conditional update, so the owner's email goes once
     * per change of state however many times Stripe delivers the event. Null
     * for an account that never had payments on (still onboarding): that is
     * Settings' story, not an alarm.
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
 * How an order came to exist: raised by someone on the staff, or bought by a
 * diver on the shop's public pages (ADR 20260822-a-package-is-entitlements-not-money).
 * Recorded at insert so the order page never has to guess it from whoever
 * holds which role today.
 */
export const orderSource = pgEnum("order_source", ["staff", "public"]);

export const orderStatus = pgEnum("order_status", [
  "open",
  "paid",
  "void",
  "uncollectible",
  /**
   * Part of what was captured has been sent back and part is still held
   * (issue #699). Distinct from `refunded`, which means nothing is left:
   * `amount_paid_cents` is still positive here and still counts as revenue,
   * and a further refund of the remainder is still allowed.
   */
  "partly_refunded",
  "refunded",
]);

/**
 * How an order's money was taken (ADR 20261009-counter-payments).
 * `stripe_invoice` is the ordinary path: a Stripe invoice on the shop's
 * connected account, settled by webhook. `cash` and `card_machine` are paid at
 * the counter outside Stripe and recorded paid; such an order carries no
 * Stripe ids unless it settled an invoice already sent, and every Stripe
 * operation refuses it either way.
 */
export const orderCollection = pgEnum("order_collection", [
  "stripe_invoice",
  "local_invoice",
  "cash",
  "card_machine",
  "bank_transfer",
  "other",
  /**
   * Charged to a hotel guest's room (fifth-loop ideas, item 57; ADR
   * 20261009-counter-payments, amended 2026-10-16): the resort's front desk
   * collects it and settles with the shop monthly. Counter money like cash,
   * with the room number, and the hotel when the shop names one.
   */
  "room_charge",
]);

/**
 * What one order line represents — free-form `other` always available since
 * shops will invoice things this catalog doesn't anticipate.
 */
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
   * A prepaid dive package (ADR 20260822-a-package-is-entitlements-not-money).
   * Its own kind rather than `other`, because the open revenue-recognition
   * question in that ADR cannot be answered from a bucket that also holds air
   * fills — whichever way it is settled, "how much of this shop's money is
   * prepaid dives not yet taken" has to be a question the orders table can
   * answer.
   */
  "dive_package",
  "pass_through_fee",
  "merchandise",
  "other",
]);

/**
 * A shop-issued order/invoice for one customer. Local, provider-neutral
 * status mirrors the Stripe invoice it is backed by; `booking_id` is optional
 * so an order can stand alone (retail sale, walk-in air fill) or settle a
 * booking's payment gate through the webhook (20260719-stripe-connect-orders).
 */
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    bookingId: uuid("booking_id").references(() => bookings.id),
    /** Null only for a standalone walk-in receipt; never a booking or invoice. */
    personId: uuid("person_id").references(() => people.id),
    createdByPersonId: uuid("created_by_person_id")
      .notNull()
      .references(() => people.id),
    status: orderStatus("status").notNull().default("open"),
    /**
     * `public` for a diver's own purchase on the shop's pages, where
     * `created_by_person_id` is the diver themselves; `staff` for everything a
     * staffer raised.
     */
    source: orderSource("source").notNull().default("staff"),
    currency: text("currency").notNull(),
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
     * The running total sent back, in minor units — the sum of every refund
     * this order has had, and never reset (issue #699).
     *
     * `amount_paid_cents` is the money still held and falls as this rises, so
     * the two together are the whole story: gross captured is their sum. It
     * exists because `amount_paid_cents` alone cannot tell a partly-refunded
     * $200 order from a $100 order that was always $100, which is a
     * distinction an owner reading a refund history needs and the revenue
     * figure does not.
     *
     * Incremented by the amount **Stripe reports refunding**, never by what
     * was asked for: Stripe is the authority on what actually moved (ADR
     * 20260806-stale-quote-and-refund-lock).
     */
    refundedCents: integer("refunded_cents").notNull().default(0),
    description: text("description"),
    /** How the money was taken; anything but `stripe_invoice` has no Stripe ids. */
    collection: orderCollection("collection").notNull().default("stripe_invoice"),
    stripeAccountId: text("stripe_account_id"),
    stripeCustomerId: text("stripe_customer_id"),
    stripeInvoiceId: text("stripe_invoice_id"),
    /**
     * The PaymentIntent that paid the invoice, read off `invoice.paid` (or
     * asked of Stripe the first time a refund or dispute names it). It is the
     * only handle a `charge.refunded` or `charge.dispute.*` event carries back
     * to this order (ADR 20261009-stripe-reversals-reach-diveday). Null until
     * paid, and always null on an order paid at the counter.
     */
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    hostedInvoiceUrl: text("hosted_invoice_url"),
    invoicePdfUrl: text("invoice_pdf_url"),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    /**
     * When an open invoice was claimed for counter money and Stripe has not yet
     * answered the out-of-band mark (`recordPaymentOnOpenOrder`). Set with the
     * claim, cleared when the claim is settled or given back; a stamp older
     * than `PAYMENT_CLAIM_STALE_AFTER_MS` belonged to a call that died.
     */
    counterClaimedAt: timestamp("counter_claimed_at", { withTimezone: true }),
    /** The room a `room_charge` order was charged to, as the front desk names it. */
    roomNumber: text("room_number"),
    /** The hotel holding that room, when the shop names one. */
    roomHotel: text("room_hotel"),
    /**
     * When the nightly sweep last tried and failed to void this unpaid public
     * package invoice, and how many times it has (issue #2304). Null and zero
     * on every order it has not refused; a refused one waits a few nights
     * before the next try, so a few invoices Stripe will never void cannot
     * fill the sweep's batch (`src/features/money/stale-package-invoices.ts`).
     */
    autoVoidFailedAt: timestamp("auto_void_failed_at", { withTimezone: true }),
    autoVoidFailures: integer("auto_void_failures").notNull().default(0),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    // Leads on the person column so deleting a person (a demo shop's cascade,
    // `discardUnusedBuyer`) probes this foreign key by index, not by scanning
    // every shop's rows; a (shop_id, …) composite cannot serve that probe.
    // `people-fk-indexes.test.ts` holds the list (fourth review, row 31).
    index("orders_person_id_idx").on(table.personId),
    uniqueIndex("orders_stripe_invoice_unique").on(table.stripeInvoiceId),
    index("orders_stripe_payment_intent_idx").on(table.stripePaymentIntentId),
    index("orders_shop_status_idx").on(table.shopId, table.status),
    index("orders_shop_booking_idx").on(table.shopId, table.bookingId),
    /** Backs listOrdersForPerson — the person-first diver workspace's payment history. */
    index("orders_shop_person_idx").on(table.shopId, table.personId),
    // Backs the command-palette's orders arm, which searches an order's own
    // description alongside the payer's name (src/features/platform/search.ts) — a leading
    // wildcard, so only a trigram GIN index can serve it (DATA-L6). The payer
    // half of that `or` already rides `people_full_name_trgm_idx`; this is the
    // half that was scanning every order the shop has ever written.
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
    /**
     * A Stripe invoice carries all three ids. Money taken at the counter
     * carries none, or, when it settled an invoice already sent (fourth UX
     * review, item 19), that invoice's three ids and never a PaymentIntent:
     * Stripe took no card for it. The ids stay so diver erasure still files
     * the Stripe customer's deletion request (`src/features/records/anonymize.ts`).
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
  ],
);

/**
 * **A dive package bought for someone else** (issue #4629, ADR
 * 20260822-a-package-is-entitlements-not-money, amendment 2026-11-16). One row
 * per gifted order. The buyer is the order's `person_id`: they pay and get the
 * receipt. The dives go straight to `recipient_person_id`, the person at the
 * email the buyer typed, when the order is paid; there is no claim step and no
 * code, so the recipient books like any diver with dives waiting.
 *
 * `send_on` is the shop-local calendar date the gift mail goes out, from the
 * shop's send window that day on; `sent_at` is stamped when the shop tick
 * claims it. A refund or a lost dispute before that date means no mail, since
 * the dives are no longer there to give (`packageOrderStillBacks`).
 */
export const packageGifts = pgTable(
  "package_gifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    /** The recipient: the person at the email the buyer typed. */
    recipientPersonId: uuid("person_id")
      .notNull()
      .references(() => people.id),
    sendOn: date("send_on").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("package_gifts_order_unique").on(table.orderId),
    // Leads on the person column, like every other people FK
    // (`people-fk-indexes.test.ts`).
    index("package_gifts_person_idx").on(table.recipientPersonId),
    // The shop tick's read: gifts still to send.
    index("package_gifts_unsent_idx").on(table.sendOn).where(sql`${table.sentAt} is null`),
  ],
);

export type PackageGift = typeof packageGifts.$inferSelect;

/**
 * A ledger of every Stripe webhook event this app has ever accepted, keyed by
 * Stripe's own globally-unique event id. The row does **two separate jobs**,
 * and they are deliberately carried by two different columns:
 *
 *  1. **The dedup claim** — `claimed_at`. `POST /api/webhooks/stripe` claims an
 *     event here before doing anything else, so a redelivered event is a no-op
 *     before it ever reaches a handler; belt-and-suspenders on top of each
 *     handler's own idempotent state machine (docs ADR
 *     20260719-stripe-connect-orders). A handler that throws *releases* the
 *     claim (`claimed_at` back to null) so Stripe's own retry genuinely
 *     re-reaches the handler (PAY-M1).
 *  2. **Chronological evidence** — `occurred_at`, Stripe's own event-creation
 *     time (not when we received it), which lets the `account.updated` handler
 *     — otherwise pure last-write-wins — refuse to apply an event that is
 *     chronologically older than one already delivered for the same connected
 *     account (`hasNewerAccountUpdate`).
 *
 * The row is therefore **never deleted**: releasing a claim nulls `claimed_at`
 * and leaves the evidence standing. Deleting it instead would erase job 2 to
 * do job 1, and a *different*, older `account.updated` would then read as
 * fresh and regress `charges_enabled` — fail-open on the flag that gates order
 * and checkout creation.
 */
export const stripeWebhookEvents = pgTable(
  "stripe_webhook_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    /** The connected account the event happened on; null for platform-only events. */
    account: text("account"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: appNowTimestamp("received_at").notNull(),
    /**
     * When this event's handling was claimed. Non-null means "claimed, and
     * treat every redelivery as a duplicate"; null means the delivery was
     * attempted, the handler failed, and the claim was given back so a
     * redelivery re-runs it. The row itself survives either way — it is still
     * the evidence that an event with this `occurred_at` was delivered.
     *
     * Defaulted rather than left bare so the column's arrival backfills every
     * pre-existing row as claimed (Postgres applies an `ADD COLUMN` default to
     * existing rows): those events were all handled successfully under the
     * old model, and a migration must not silently re-open them to redelivery.
     */
    claimedAt: appNowTimestamp("claimed_at"),
  },
  (table) => [
    index("stripe_webhook_events_account_type_idx").on(table.account, table.type, table.occurredAt),
  ],
);

/**
 * A hosted Stripe Checkout attempt for a public booking (or party of
 * bookings), on the shop's connected account. `pending` means the diver was
 * handed a payment link that may still be paid; `completed` is only ever set
 * from Stripe's own evidence (webhook or a direct API read), never from a
 * return-URL claim. Abandonment costs nothing: the bookings it covers simply
 * stay unpaid, exactly as if the shop had no checkout at all.
 * See 20260721-checkout-at-booking.
 */
export const checkoutStatus = pgEnum("checkout_status", ["pending", "completed", "expired"]);

/**
 * What a checkout pays for (issue #2718). `fare` is a seat: the one purpose
 * whose completion settles the covered bookings through the payment gate. `tip`
 * is a post-trip tip on the diver's recap page: always exactly one booking,
 * never a deposit or a promotion, and its completion settles nothing but the
 * checkout itself (ADR 20260726-post-trip-tipping, amended 2026-11-03). Every
 * read of this table names the purposes it means (`fareCheckout()` /
 * `tipCheckout()` in `src/db/money/checkout-purpose.ts`): the checkout-purpose guard
 * (`scripts/check-checkout-purpose.mjs`).
 */
export const checkoutPurpose = pgEnum("checkout_purpose", ["fare", "tip"]);

export const bookingCheckouts = pgTable(
  "booking_checkouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    tripId: uuid("trip_id")
      .notNull()
      .references(() => trips.id),
    status: checkoutStatus("status").notNull().default("pending"),
    /** See `checkoutPurpose`: only a `fare` completion settles a seat. */
    purpose: checkoutPurpose("purpose").notNull().default("fare"),
    stripeAccountId: text("stripe_account_id").notNull(),
    stripeSessionId: text("stripe_session_id").notNull(),
    /**
     * The `cus_…` object Stripe created for this session, once Stripe says one
     * exists. Sessions are opened with `customer_creation: "if_required"`, so
     * Stripe mints a Customer only when it settles (or attempts to) and never
     * for an abandoned one: **null means no Customer object was created**, not
     * that a write was missed. Recorded so diver erasure can raise a real
     * obligation against it instead of guessing (issue #1621, ADR
     * 20260803-processor-erasure-obligations) — the same class of pointer
     * `orders.stripe_customer_id` already carries, and excluded from the shop
     * export for the same reason.
     *
     * **For a row written before `20260911222255_checkout-stripe-customer`,
     * null also means the column did not exist yet**, and nothing on the row
     * tells that apart from the abandoned case. A `pending` row self-heals —
     * the webhook and `refreshCheckoutFromStripe` both record what Stripe
     * reports — but a `completed` one is never read from Stripe again, so its
     * null is permanent. There is no backfill because H-20260815-no-legacy says so: the rows
     * predating the column are seed and demo data. The promise that survives
     * either way is the manual half — `pushSessionTargets` raises
     * `stripe_checkout_session_snapshot` for every session row regardless of
     * this column, so an owner still files Stripe's data-deletion request and
     * erasure never reports that nothing is owed (`security-reviewer`,
     * 2026-09-12).
     */
    stripeCustomerId: text("stripe_customer_id"),
    /** Stripe's hosted payment page; shown again as the recovery link while the session is open. */
    checkoutUrl: text("checkout_url"),
    /**
     * The email Stripe received at checkout creation (`customerEmail` on
     * `startBookingCheckout`), stored durably here. For a party checkout this
     * is the one submitter's address — `booking_checkout_bookings` links every
     * covered booking with no lead/ordering marker, so re-deriving "the
     * purchaser" from that join is unreliable; this column is the actual
     * source of truth for who to contact about this checkout attempt
     * (abandoned-cart recovery, docs ADR 20260726-abandoned-checkout-recovery).
     */
    customerEmail: text("customer_email"),
    /** Set once a recovery email has gone out, so a re-run of the recovery scan never double-sends. */
    abandonedRecoverySentAt: timestamp("abandoned_recovery_sent_at", { withTimezone: true }),
    /**
     * The deal handed to Stripe on this attempt, if any: a trip's last-minute
     * deal or a shop-wide code, resolved in that order. A completed checkout
     * carrying it is one redemption
     * (ADR 20261102-a-redemption-is-a-completed-checkout). Null for an
     * undiscounted checkout.
     */
    dealId: uuid("deal_id").references(() => deals.id),
    /**
     * The code text the diver actually typed, as the deal above resolved it. A snapshot, so a later edit or delete of the
     * code can't rewrite what this diver was quoted.
     */
    promoCode: text("promo_code"),
    /**
     * Percent off, as applied to *this* session at the moment it was created —
     * the one figure that makes the discount reconstructible later without
     * asking Stripe anything (PAY-M3). Both promotion flavors are percent-only
     * by house rule (`deals_discount_range`: 5..90 for a last-minute
     * deal, 1..100 for a shop-wide code) and neither restricts the
     * coupon to particular line items, so a single percent describes the whole
     * discount on the whole session, gear lines included.
     *
     * Written only when a promotion code was genuinely handed to Stripe, never
     * merely because one was available, and never re-derived afterwards from
     * whatever promo happens to be live on the trip — that would discount
     * full-price divers on a promoted trip and under-refund people who owe
     * nothing.
     *
     * Null means "no discount snapshot exists": an undiscounted checkout, or a
     * row written before this column existed. Those older rows keep the
     * conservative pre-column behaviour — a shop-wide code is still
     * reconstructible from its `deal_id`, and anything else falls back to the
     * asked total (`attributableTotalCents`, src/db/money/checkouts/reads.ts). A completion
     * is never refused and never recorded as zero for want of this figure.
     */
    appliedDiscountPercent: integer("applied_discount_percent"),
    /**
     * The fixed-amount counterpart to `applied_discount_percent`: the minor
     * units a "$20 off" promotion was worth on *this* session — already capped
     * at what the discountable lines came to, so it is never more than the
     * session could lose. At most one of the two is set.
     */
    appliedDiscountCents: integer("applied_discount_cents"),
    /**
     * What this session's promotion actually took off the asked total, in
     * minor units, whichever way Stripe was told. With a pass-through fee the
     * discount is worked out on the discountable lines only and handed over as
     * a fixed coupon; if that coupon cannot be made, the percent code goes out
     * and discounts the gross, fee included. The reports read this one figure
     * rather than re-deriving it from the percent. Null: no promotion.
     */
    discountOffCents: integer("discount_off_cents"),
    currency: text("currency").notNull(),
    /** Price snapshot at checkout time, so a later trip re-price never rewrites what was asked. */
    amountPerDiverCents: integer("amount_per_diver_cents").notNull(),
    totalCents: integer("total_cents").notNull(),
    /** Snapshot of the separately reported pass-through fee total. */
    passThroughCents: integer("pass_through_cents").notNull().default(0),
    /** Snapshot of whether Stripe Tax was enabled when this session was created. */
    taxEnabled: boolean("tax_enabled").notNull().default(false),
    /** Stripe-reported tax for the completed session; null while no evidence exists. */
    taxCents: integer("tax_cents"),
    /**
     * What actually *settled*, as Stripe itself reported it on the completed
     * session (`amount_total`) — the counterpart to `totalCents` above, which
     * is what DiveDay *asked* for. The two differ whenever Stripe applied a
     * discount, so this is the only figure a refund or a revenue report may
     * treat as money the shop received. Null means no settled figure exists:
     * a row predating this column, a checkout that never completed, or a
     * completion where Stripe reported no total — callers fall back to the
     * asked amounts rather than treating null as zero.
     */
    settledTotalCents: integer("settled_total_cents"),
    /** Exact provider settlement evidence is incomplete or contradicts the quote. Billing must wait. */
    collectionNeedsReview: boolean("collection_needs_review").notNull().default(false),
    /**
     * True when the amount charged is a deposit (a balance is still due), so a
     * completed session settles the covered bookings to `deposit_paid` rather
     * than `paid`. False (the default) is the full-fare checkout.
     */
    isDeposit: boolean("is_deposit").notNull().default(false),
    /** Stripe expires unfinished Checkout sessions; kept so the UI can be honest about a dead link. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /**
     * When Stripe reported this session's delayed-notification payment
     * *failed* (`checkout.session.async_payment_failed`, PAY-L1). Null is the
     * normal state and means only "no failure was reported" — not that the
     * payment succeeded.
     *
     * A session whose async payment failed can no longer be paid, so the row's
     * `status` moves to `expired`, the existing terminal for "this local
     * checkout is no longer payable": recovery emails stop
     * (`dueCheckoutRecovery`), a later completion cannot resurrect it
     * (`markCheckoutPaidBySessionId`'s disqualification check), and no
     * `booking_payments` row is touched because none was ever written for an
     * unsettled async payment. This column is what keeps the two causes apart —
     * a session that simply timed out unpaid versus one whose payment was
     * attempted and bounced — without adding a `checkout_status` value that
     * every consumer of that enum would have to learn
     * (ADR 20260803-async-payment-failed).
     */
    asyncPaymentFailedAt: timestamp("async_payment_failed_at", { withTimezone: true }),
    /**
     * The PaymentIntent the session settled through, off its completion
     * event. The handle a `charge.refunded` or `charge.dispute.*` event
     * carries back to this checkout (ADR 20261009-stripe-reversals-reach-diveday).
     */
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    /**
     * Minor units reversed off this session's charge so far, by every path:
     * DiveDay's own cancellation refunds and a refund made in the Stripe
     * dashboard alike. The checkout's twin of `orders.refunded_cents`, and the
     * figure Stripe's cumulative `amount_refunded` is compared against, so a
     * refund DiveDay made itself is never counted a second time when its
     * webhook arrives.
     */
    refundedCents: integer("refunded_cents").notNull().default(0),
    /**
     * When Stripe reported this session paid after DiveDay had already closed
     * it (`expired`: a stale quote retired, a reschedule, a seat that changed
     * type) — issue #2335. The diver's card was charged, but the checkout stays
     * `expired` and no seat is marked paid from it, because the price it quoted
     * no longer describes any seat. Null is the normal state.
     *
     * Paired with `paid_after_close_cents`, what Stripe captured. The money is
     * owed back until `refunded_cents` reaches it, by DiveDay's own refund from
     * the Orders index or by one made in the Stripe dashboard; that comparison,
     * not a third column, is what takes it off the queue.
     */
    paidAfterCloseAt: timestamp("paid_after_close_at", { withTimezone: true }),
    paidAfterCloseCents: integer("paid_after_close_cents"),
    createdAt: appNowTimestamp("created_at").notNull(),
  },
  (table) => [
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
    // The snapshot of what Stripe was told to take off this session. Bounded to
    // a real percentage so a corrupt value can never reconstruct a *larger*
    // attributable total than was asked for — 1..100 spans both flavors'
    // own ranges (trip deals 5..90, shop-wide codes 1..100).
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
    // A tip is a whole amount the diver chose: no deposit, no promotion, no
    // discount snapshot and no tax (ADR 20260726-post-trip-tipping), so a fare
    // reader that forgets the purpose still cannot read a tip as a discounted
    // or deposit seat.
    check(
      "booking_checkouts_tip_shape",
      sql`${table.purpose} <> 'tip' or (not ${table.isDeposit} and ${table.dealId} is null and ${table.appliedDiscountPercent} is null and ${table.appliedDiscountCents} is null and ${table.discountOffCents} is null and not ${table.taxEnabled} and ${table.passThroughCents} = 0)`,
    ),
    // The abandoned-checkout-recovery scan's exact predicate (pending, not yet
    // recovered), so the daily cron doesn't force a sequential scan of the
    // whole table's history as it grows (docs ADR
    // 20260726-abandoned-checkout-recovery).
    index("booking_checkouts_recovery_scan_idx")
      .on(table.createdAt)
      .where(sql`${table.status} = 'pending' and ${table.abandonedRecoverySentAt} is null`),
  ],
);

/** The bookings one checkout pays for — a party checkout covers several. */
export const bookingCheckoutBookings = pgTable(
  "booking_checkout_bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => bookingCheckouts.id),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => bookings.id),
    /**
     * This diver's priced rental-gear subtotal on this checkout, snapshotted
     * at checkout-creation time (docs ADR 20260801-checkout-upsells-rental-gear).
     * 0 means either no gear was chosen or (for a historical row predating
     * this column) gear was never part of checkout — both read the same way:
     * nothing to attribute to gear for this diver on this payment.
     */
    /** This booking's trip-fee share after package coverage, snapshotted. */
    tripCents: integer("trip_cents"),
    /** This booking's allocated pass-through fee, excluded from revenue. */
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
  ],
);

/**
 * A card dispute (a chargeback, or an inquiry before one) a diver's bank opened
 * against a charge DiveDay took — one row per Stripe dispute, kept current by
 * the `charge.dispute.*` webhooks (ADR 20261009-stripe-reversals-reach-diveday).
 *
 * Exactly one of `order_id`/`checkout_id` names what was disputed: a dispute on
 * a charge DiveDay never made (the shop's own till on the same Stripe account)
 * is not recorded at all. While `closed_at` is null the owner sees a Today row
 * with the amount and the evidence deadline.
 *
 * Never moves money and never rewrites the order or the seat. A dispute the
 * shop lost is written as a reversal line of its own (`reversed_at`, issue
 * #2292): the order still says what was paid, and the order page and Reports'
 * money out show what the bank took back.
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
    orderId: uuid("order_id").references(() => orders.id),
    checkoutId: uuid("checkout_id").references(() => bookingCheckouts.id),
    amountCents: integer("amount_cents").notNull(),
    currency: text("currency").notNull(),
    /** Stripe's own reason code (`fraudulent`, `product_not_received`, …), verbatim. */
    reason: text("reason"),
    /** Stripe's own status code (`needs_response`, `under_review`, `won`, …), verbatim. */
    status: text("status").notNull(),
    /** When Stripe stops accepting evidence. Null when Stripe names no deadline. */
    evidenceDueBy: timestamp("evidence_due_by", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    /** Set once the dispute is decided (won, lost, or a warning closed). */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /**
     * The reversal line (issue #2292): when the dispute closed `lost`, so its
     * amount left the shop's money. Set by the first lost close and never
     * cleared or moved, so a replayed close writes no second reversal. Null
     * for every dispute not lost.
     */
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    /**
     * The `created` time of the newest event applied. An older event delivered
     * late never overwrites a newer one — Stripe does not promise order.
     */
    lastEventAt: timestamp("last_event_at", { withTimezone: true }).notNull(),
    createdAt: appNowTimestamp("created_at").notNull(),
    updatedAt: appNowTimestamp("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("payment_disputes_stripe_dispute_unique").on(table.stripeDisputeId),
    /** Today's read: one shop's undecided disputes. */
    index("payment_disputes_shop_open_idx")
      .on(table.shopId, table.evidenceDueBy)
      .where(sql`${table.closedAt} is null`),
    index("payment_disputes_shop_order_idx").on(table.shopId, table.orderId),
    check("payment_disputes_amount_nonnegative", sql`${table.amountCents} >= 0`),
    check(
      "payment_disputes_one_target",
      sql`(${table.orderId} is null) <> (${table.checkoutId} is null)`,
    ),
  ],
);

/**
 * **A Stripe payout**: money Stripe moved from a shop's connected account to
 * its bank, one row per Stripe payout, kept current by the `payout.paid` and
 * `payout.failed` and `payout.canceled` webhooks (ADR 20261012-payouts-reach-diveday).
 *
 * This is the line that ties Reports to the bank statement: "Paid out $1,842
 * on Oct 3, covering Sep 27 to Oct 1". The amount, currency and arrival date
 * are Stripe's own, verbatim off the event. `covered_from`/`covered_to` and
 * `fee_cents` are a summary of the payout's balance transactions, asked of
 * Stripe once, after the paid webhook has answered, and never at render; null means Stripe
 * did not say (a read that was refused), never zero. A manual or instant
 * payout, which Stripe will not itemize, has a fee from its own balance
 * transaction and no span.
 *
 * Informs, never moves money. A failed payout is Stripe's to retry and the
 * shop's to fix in its own Stripe account; DiveDay only says so.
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
    /** When Stripe says the money reaches (or reached) the bank. */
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
    /** Reports' and the Orders index's read: one shop's live payouts by arrival. */
    index("stripe_payouts_shop_arrival_idx")
      .on(table.shopId, table.arrivalDate)
      .where(sql`${table.deletedAt} is null`),
  ],
);

/**
 * A refund Stripe accepted and then reported **failed or canceled**
 * (`charge.refund.updated`, issue #2291): the card was closed, the bank sent
 * it back. The money is in the shop's Stripe balance again, so the refund
 * recorded on the order or checkout is reversed in the same transaction this
 * row is written in, and the diver is owed it.
 *
 * One row per Stripe refund (`stripe_refund_id` is unique), which is what makes
 * a redelivered event a no-op. The row is owed on the Orders index until the
 * order's or checkout's `refunded_cents` is back at
 * `owed_until_refunded_cents` (its figure before the reversal): a new refund,
 * from DiveDay or from the Stripe dashboard, takes it off the queue. Nothing
 * re-issues the refund automatically.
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
    orderId: uuid("order_id").references(() => orders.id),
    checkoutId: uuid("checkout_id").references(() => bookingCheckouts.id),
    /** The seat whose payment row went back to its state before the refund, when one did. */
    bookingId: uuid("booking_id").references(() => bookings.id),
    /** What the failed refund was for; what came back to the shop. */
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
  ],
);

export const orderLineItems = pgTable(
  "order_line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shops.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    /** Set for a package line so a later paid webhook can grant it. */
    packageId: uuid("package_id").references(() => divePackages.id),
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
  ],
);

export const paymentOperationKind = pgEnum("payment_operation_kind", [
  "checkout_session",
  "invoice",
  "refund",
]);

/**
 * `started` is written and committed *before* the Stripe call it describes —
 * the durable evidence a crash between "Stripe was asked" and "the local
 * order/checkout/payment row was written" leaves behind. `succeeded`/`failed`
 * mean the Stripe call itself returned; a row still `started` past a short
 * staleness window is exactly the "indeterminate operation" CR-005 exists to
 * surface (`listUnfinished`, src/db/platform/unfinished.ts).
 */
export const paymentOperationStatus = pgEnum("payment_operation_status", [
  "started",
  "succeeded",
  "failed",
]);

/**
 * One row per attempted Stripe side effect (create a Checkout session, create
 * or refund an invoice, refund a checkout) — written before the call, not
 * after, so the attempt itself is durable even if the process dies mid-call
 * or the local order/checkout/payment write that should follow never
 * happens. `id` is also the deterministic idempotency-key material
 * (`idempotencyKeyFor`, src/db/money/payment-operations.ts): retrying the same
 * logical attempt reuses the same intent row and the same Stripe idempotency
 * key, so a retry after a lost response converges on one Stripe object
 * instead of creating a second one. Exactly one of `tripId`/`bookingId`/
 * `orderId`/`checkoutId` is populated, matching `kind` (CR-005).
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
    /** Set for a checkout_session intent — which trip's booking(s) this session is for. */
    tripId: uuid("trip_id").references(() => trips.id),
    /**
     * Set for an invoice intent that settles a booking's payment gate (null
     * for a booking-less order), or for a checkout-refund intent
     * (refundBookingOnCancellation operates by bookingId, not a
     * booking_checkouts row — it never has one in hand).
     */
    bookingId: uuid("booking_id").references(() => bookings.id),
    /** Set for a refund intent against an order's invoice. */
    orderId: uuid("order_id").references(() => orders.id),
    /**
     * Set for a refund intent against a checkout as a whole: a reversal Stripe
     * made that no seat was matched to (`parkStripeReversal`), or the refund of
     * money captured after the checkout closed (`refundPaidAfterCloseCheckout`).
     */
    checkoutId: uuid("checkout_id").references(() => bookingCheckouts.id),
    /**
     * The capped discount a checkout_session attempt is spending, written under
     * the promo's advisory lock before Stripe is called. A `started` intent
     * carrying one is a reservation against the cap (`discountCapReached`,
     * src/db/money/promo-caps.ts), so two attempts at a code's last use cannot both
     * reach Stripe.
     */
    dealId: uuid("deal_id").references(() => deals.id),
    /** The Stripe object id once known, even if the local finalize write then failed. */
    stripeObjectId: text("stripe_object_id"),
    /**
     * Set only on a parked unattributed reversal (`parkStripeReversal`, issue
     * #2293): the money a dashboard refund on a party checkout took that no
     * seat carries yet. Staff match it to seats from the Orders index; each
     * match takes what the seat held off this figure, and the row resolves at
     * zero. Null on every other intent.
     */
    amountCents: integer("amount_cents"),
    errorMessage: text("error_message"),
    startedAt: appNowTimestamp("started_at").notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    index("payment_operation_intents_shop_status_idx").on(table.shopId, table.status),
    // `claimBookingsForCheckout`'s stale-intent sweep (src/db/money/payment-operations.ts,
    // DATA-M1) runs on every checkout click and is deliberately cross-shop, so
    // the `(shop_id, status)` index above cannot serve it at all. Partial on
    // `status = 'started'` because that is the only status the sweep ever looks
    // at and it is a vanishing slice of the table — every intent resolves within
    // one Stripe round trip, so the index stays a handful of rows wide however
    // large the resolved history grows.
    //
    // `kind` leads the key: the sweep pins it (`= 'checkout_session'`) and then
    // takes a range on `started_at`, so equality-before-range is the order a
    // single index scan can walk. (The review that raised DATA-M1 prescribed a
    // bare `(started_at)`; the query also filters `kind`, and including it costs
    // nothing on an index this small.)
    // A Stripe object back to the intent that made it: the refund and
    // paid-after-close readers (`refunds.ts`, `checkouts-paid-after-close.ts`)
    // look an intent up by `stripe_object_id` alone, on a table every Stripe
    // call appends to. Partial: an intent that never reached Stripe has none.
    index("payment_operation_intents_stripe_object_idx")
      .on(table.stripeObjectId)
      .where(sql`${table.stripeObjectId} is not null`),
    // The in-flight lookups by seat or order (`payments.ts`, `refunds.ts`, `orders.ts`)
    // read one booking's or one order's intents out of a table every Stripe call appends to.
    index("payment_operation_intents_booking_idx")
      .on(table.bookingId)
      .where(sql`${table.bookingId} is not null`),
    index("payment_operation_intents_order_idx")
      .on(table.orderId)
      .where(sql`${table.orderId} is not null`),
    index("payment_operation_intents_stale_scan_idx")
      .on(table.kind, table.startedAt)
      .where(sql`${table.status} = 'started'`),
    check(
      "payment_operation_intents_amount_nonnegative",
      sql`${table.amountCents} is null or ${table.amountCents} >= 0`,
    ),
  ],
);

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
      .references(() => people.id),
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

export type StripeWebhookEvent = typeof stripeWebhookEvents.$inferSelect;

export type BookingCheckout = typeof bookingCheckouts.$inferSelect;

export type PaymentDispute = typeof paymentDisputes.$inferSelect;
export type StripePayout = typeof stripePayouts.$inferSelect;

export type Deal = typeof deals.$inferSelect;
export type DealStatus = (typeof dealStatus.enumValues)[number];

export type PaymentOperationIntent = typeof paymentOperationIntents.$inferSelect;

export type PaymentOperationKind = (typeof paymentOperationKind.enumValues)[number];
