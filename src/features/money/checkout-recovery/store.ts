import {
  and,
  asc,
  eq,
  getViewSelectedFields,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  not,
  sql,
} from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  findCourtesyEmailRecipientByAddress,
  issuePersonCourtesyEmailUnsubscribeToken,
} from "@/db/messages/courtesy-email";
import { notificationProviderForDb, sendNotification } from "@/db/messages/notifications";
import {
  markCheckoutExpiredBySessionId,
  markCheckoutPaidBySessionId,
  recordCheckoutStripeCustomer,
} from "@/db/money/checkouts";
import { checkoutProviderFromEnvironment } from "@/db/money/stripe-providers";
import { freshEachTurn, unshownOrder } from "@/db/platform/query-helpers";
import { fareCheckouts } from "@/db/schema";
import {
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  includingDeleted,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatHeld } from "@/db/trips/trips";
import { shopClock } from "@/features/day/shop-clock";
import {
  type NotificationDelivery,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications/index";
import { DEFAULT_SEND_WINDOW } from "@/lib/messages/send-window";
import { type CheckoutProvider, sessionIsSettled } from "@/lib/money/payments/checkout";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { dueCheckoutRecovery, RECOVERY_DELAY_HOURS } from "./rules";

/** One cron tick's worth of work — keeps a growing backlog from starving the other jobs on the same daily run. */
const BATCH_LIMIT = 200;

export type CheckoutRecoveryRunSummary = {
  /** Pending checkouts old enough to be worth reconciling with Stripe. */
  scanned: number;
  sent: number;
  /** Reconciled as no longer pending (paid or expired) — nothing to send. */
  resolved: number;
  /** The trip or a linked booking was cancelled since checkout started — never send. */
  cancelled: number;
  /** The trip already departed — a "your spot is held" nudge would be meaningless. */
  departed: number;
  /** A linked booking settled through another channel, so this Stripe session is stale. */
  settled: number;
  /** Stripe couldn't be reached to reconcile this run; retried next run. */
  unreconciled: number;
  /** The recipient has opted out of courtesy email — a nudge is not owed to them. */
  optedOut: number;
  /** The address belongs to nobody in this shop; left pending, since a person row can appear later. */
  unaddressable: number;
  failed: number;
  /** Outside the shop's waking hours; the next hourly tick looks again. */
  deferred: number;
  /** Open and unpaid at Stripe, but the shop switched reminders off: reconciled, never emailed, left pending. */
  switchedOff: number;
};

export type SendDueCheckoutRecoveriesOptions = {
  now?: Date;
  emailProvider?: NotificationProvider;
  checkoutProvider?: CheckoutProvider;
  batchLimit?: number;
};

/**
 * Sends a recovery email for each checkout unpaid long enough, across all shops. A local `pending`
 * row is a lead, not proof: only a session Stripe confirms open and unpaid is emailed, and a failed
 * lookup is neither resolved nor sent. A departed, cancelled or otherwise-settled checkout is
 * written back `expired` at once, or it would refill every run's `BATCH_LIMIT`.
 * (ADR 20260726-abandoned-checkout-recovery)
 */
// length-ok: over the limit when the rule was set
export async function sendDueCheckoutRecoveries(
  db: AppDb,
  options: SendDueCheckoutRecoveriesOptions = {},
): Promise<CheckoutRecoveryRunSummary> {
  const now = options.now ?? nowDate();
  const origin = publicAppUrl();
  const emailProvider = notificationProviderForDb(options.emailProvider);
  const checkoutProvider = options.checkoutProvider ?? checkoutProviderFromEnvironment();
  const staleBefore = new Date(now.getTime() - RECOVERY_DELAY_HOURS * HOUR_MS);

  // A safe superset of `dueCheckoutRecovery`, which decides per row below. Oldest-due-first, so
  // the retryable rows that re-appear each run are not starved behind fresher ones.
  const candidates = await db
    .select({ checkout: getViewSelectedFields(fareCheckouts), trip: tripsWithDeleted, shop: shops })
    .from(fareCheckouts)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, fareCheckouts.tripId))
    .innerJoin(shops, eq(shops.id, fareCheckouts.shopId))
    .where(
      and(
        eq(fareCheckouts.status, "pending"),
        isNull(fareCheckouts.abandonedRecoverySentAt),
        lte(fareCheckouts.createdAt, staleBefore),
        gt(fareCheckouts.expiresAt, now),
        // Only shops inside their send window right now. A shop that is asleep
        // would otherwise fill the batch oldest-first with rows the loop below
        // can only defer, and starve a shop whose window is open.
        sql`extract(hour from (${now.toISOString()}::timestamptz at time zone ${shops.timezone})) >= ${DEFAULT_SEND_WINDOW.startHour}
          and extract(hour from (${now.toISOString()}::timestamptz at time zone ${shops.timezone})) < ${DEFAULT_SEND_WINDOW.endHour}`,
      ),
    )
    .orderBy(...unshownOrder(asc(fareCheckouts.createdAt), asc(fareCheckouts.id)))
    .limit(options.batchLimit ?? BATCH_LIMIT);

  const summary: CheckoutRecoveryRunSummary = {
    scanned: candidates.length,
    sent: 0,
    resolved: 0,
    cancelled: 0,
    departed: 0,
    settled: 0,
    unreconciled: 0,
    optedOut: 0,
    unaddressable: 0,
    failed: 0,
    deferred: 0,
    switchedOff: 0,
  };
  if (candidates.length === 0) return summary;

  // One cancelled diver makes a party checkout's total stale.
  const candidateIds = candidates.map((c) => c.checkout.id);
  const cancelledBookingLinks = await db
    .select({ checkoutId: checkoutBookingsOfEitherPurpose.checkoutId })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(bookings, eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId))
    .where(
      and(
        inArray(checkoutBookingsOfEitherPurpose.checkoutId, candidateIds),
        // Cancelled, or released at the desk: "your spot is still held" would be false.
        not(seatHeld),
      ),
    );
  const checkoutIdsWithACancelledBooking = new Set(cancelledBookingLinks.map((l) => l.checkoutId));

  // Counter cash, a staff order or a manual waiver write `booking_payments`, and Stripe still
  // reports the old session open, so only the local ledger knows.
  const settledBookingLinks = await db
    .select({ checkoutId: checkoutBookingsOfEitherPurpose.checkoutId })
    .from(checkoutBookingsOfEitherPurpose)
    .innerJoin(
      bookingPayments,
      and(
        eq(bookingPayments.shopId, checkoutBookingsOfEitherPurpose.shopId),
        eq(bookingPayments.bookingId, checkoutBookingsOfEitherPurpose.bookingId),
      ),
    )
    .where(
      and(
        inArray(checkoutBookingsOfEitherPurpose.checkoutId, candidateIds),
        ne(bookingPayments.status, "unpaid"),
      ),
    );
  const checkoutIdsWithASettledBooking = new Set(settledBookingLinks.map((l) => l.checkoutId));

  for (const { checkout, trip, shop } of candidates) {
    if (!dueCheckoutRecovery(checkout, now)) continue;

    // A trip's status never flips on departure, so departure needs its own check.
    if (trip.startsAt <= now) {
      await markCheckoutExpiredBySessionId(db, checkout.stripeSessionId);
      summary.departed += 1;
      continue;
    }

    if (trip.status !== "scheduled" || checkoutIdsWithACancelledBooking.has(checkout.id)) {
      await markCheckoutExpiredBySessionId(db, checkout.stripeSessionId);
      summary.cancelled += 1;
      continue;
    }

    if (checkoutIdsWithASettledBooking.has(checkout.id)) {
      await markCheckoutExpiredBySessionId(db, checkout.stripeSessionId);
      summary.settled += 1;
      continue;
    }

    // Before the Stripe lookup, so a shop asleep costs no API calls.
    if (!shopClock(shop, now).maySend("checkout_recovery")) {
      summary.deferred += 1;
      continue;
    }

    // Not `refreshCheckoutFromStripe`: on a failed call it returns the unchanged local row, which
    // would read as "Stripe confirmed still pending".
    const lookup = await checkoutProvider.retrieveCheckoutSession(
      checkout.stripeAccountId,
      checkout.stripeSessionId,
    );
    if (lookup.status !== "ok") {
      summary.unreconciled += 1;
      continue;
    }
    // Every path that reads a session back records the Customer it reports.
    if (lookup.session.stripeCustomerId) {
      await recordCheckoutStripeCustomer(db, {
        stripeSessionId: checkout.stripeSessionId,
        stripeCustomerId: lookup.session.stripeCustomerId,
      });
    }
    if (sessionIsSettled(lookup.session)) {
      // Stripe's settled total, recorded as the webhook path does.
      await markCheckoutPaidBySessionId(db, {
        stripeSessionId: checkout.stripeSessionId,
        settledTotalCents: lookup.session.amountTotalCents,
        settledTaxCents: lookup.session.taxAmountCents,
      });
      summary.resolved += 1;
      continue;
    }
    if (lookup.session.stripeStatus === "expired") {
      await markCheckoutExpiredBySessionId(db, checkout.stripeSessionId);
      summary.resolved += 1;
      continue;
    }
    // The switch gates only the email; reconciliation above runs either way.
    if (!shop.checkoutRecoveryEnabled) {
      summary.switchedOff += 1;
      continue;
    }
    if (!checkout.checkoutUrl) {
      summary.unreconciled += 1;
      continue;
    }

    // Re-checked just before sending: each Stripe lookup takes real time, and the batch-start
    // snapshots may be stale by this checkout's turn.
    const [freshTrip] = await freshEachTurn(
      // mutation-ok: an id names one row
      db.select({ status: trips.status }).from(trips).where(eq(trips.id, trip.id)).limit(1),
    );
    if (freshTrip?.status !== "scheduled") {
      await markCheckoutExpiredBySessionId(db, checkout.stripeSessionId);
      summary.cancelled += 1;
      continue;
    }
    const [freshlyCancelled] = await freshEachTurn(
      db
        .select({ checkoutId: checkoutBookingsOfEitherPurpose.checkoutId })
        .from(checkoutBookingsOfEitherPurpose)
        .innerJoin(bookings, eq(bookings.id, checkoutBookingsOfEitherPurpose.bookingId))
        .where(and(eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id), not(seatHeld)))
        .limit(1), // mutation-ok: only the first row is read
    );
    if (freshlyCancelled) {
      await markCheckoutExpiredBySessionId(db, checkout.stripeSessionId);
      summary.cancelled += 1;
      continue;
    }
    const [freshlySettled] = await freshEachTurn(
      db
        .select({ checkoutId: checkoutBookingsOfEitherPurpose.checkoutId })
        .from(checkoutBookingsOfEitherPurpose)
        .innerJoin(
          bookingPayments,
          and(
            eq(bookingPayments.shopId, checkoutBookingsOfEitherPurpose.shopId),
            eq(bookingPayments.bookingId, checkoutBookingsOfEitherPurpose.bookingId),
          ),
        )
        .where(
          and(
            eq(checkoutBookingsOfEitherPurpose.checkoutId, checkout.id),
            ne(bookingPayments.status, "unpaid"),
          ),
        )
        .limit(1), // mutation-ok: only the first row is read
    );
    if (freshlySettled) {
      await markCheckoutExpiredBySessionId(db, checkout.stripeSessionId);
      summary.settled += 1;
      continue;
    }

    // Consent is resolved as late as possible. A commercial send honours the opt-out and carries a
    // working unsubscribe link, or does not go (ADR 20260814-checkout-recovery-is-commercial).
    if (!checkout.customerEmail) {
      summary.failed += 1;
      continue;
    }
    if (!origin) {
      // An unsubscribe link needs a public origin.
      summary.failed += 1;
      continue;
    }
    const recipient = await findCourtesyEmailRecipientByAddress(db, {
      shopId: shop.id,
      email: checkout.customerEmail,
    });
    if (!recipient) {
      // No person row behind the address: nothing to opt out, and no token to
      // mint against. Never treated as "the opt-out check passed".
      summary.unaddressable += 1;
      continue;
    }
    if (recipient.optedOut) {
      summary.optedOut += 1;
      continue;
    }
    const unsubscribeToken = await issuePersonCourtesyEmailUnsubscribeToken(db, {
      shopId: shop.id,
      personId: recipient.personId,
    });

    // Claim before sending: whoever flips the column from null owns the one send.
    const [claimed] = await db
      .update(checkoutsOfEitherPurpose)
      .set({ abandonedRecoverySentAt: now })
      .where(
        and(
          eq(checkoutsOfEitherPurpose.id, checkout.id),
          isNull(checkoutsOfEitherPurpose.abandonedRecoverySentAt),
        ),
      )
      .returning({ id: checkoutsOfEitherPurpose.id });
    if (!claimed) continue;
    const release = () =>
      db
        .update(checkoutsOfEitherPurpose)
        .set({ abandonedRecoverySentAt: null })
        .where(eq(checkoutsOfEitherPurpose.id, checkout.id));

    let delivery: NotificationDelivery;
    try {
      delivery = await sendNotification(
        db,
        {
          kind: "checkout_recovery",
          checkoutId: checkout.id,
          shopId: shop.id,
          to: checkout.customerEmail,
          // The language the diver booked in, recorded on them as the checkout
          // started, then the shop's.
          locale: recipientLocale(recipient.locale, shop.defaultLocale),
          shopName: shop.name,
          tripTitle: trip.title,
          startsAt: trip.startsAt,
          endsAt: trip.endsAt,
          timezone: shop.timezone,
          checkoutUrl: checkout.checkoutUrl,
          unsubscribeUrl: new URL(`/unsubscribe/${unsubscribeToken}`, `${origin}/`).toString(),
        },
        emailProvider,
      );
    } catch (error) {
      await release();
      throw error;
    }

    if (delivery.status === "sent") {
      summary.sent += 1;
    } else {
      // A retry the send queue already holds keeps the claim: releasing it
      // would have the next scan send the same mail beside the queue's own.
      if (!(delivery.status === "failed" && delivery.retryQueued)) await release();
      summary.failed += 1;
    }
  }

  return summary;
}
