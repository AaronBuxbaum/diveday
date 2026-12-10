import { and, eq } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import type { BookingCheckout, Order } from "@/db/schema";
import { bookingCheckouts, orders } from "@/db/schema";
import type { PaymentSource, PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { log } from "@/lib/platform/log";
import { recordCheckoutPaymentIntent } from "./checkouts";
import { recordOrderPaymentIntent, stripeInvoiceOf } from "./orders";
import { paymentSourceLookupFromEnvironment } from "./stripe-providers";

type StripePaymentIntentRef = { stripeAccountId: string; paymentIntentId: string };

/**
 * What a Stripe charge DiveDay is told about was for: one of its own orders
 * (an invoice), one of its own booking checkouts, a post-trip tip, or nothing
 * DiveDay raised. A tip is its own kind so that no caller can mistake it for a
 * seat's money.
 */
export type StripePaymentTarget =
  | { kind: "order"; order: Order }
  | { kind: "checkout"; checkout: BookingCheckout }
  | { kind: "tip"; checkout: BookingCheckout }
  | { kind: "none" };

/**
 * Stripe could not be asked which object a PaymentIntent paid for. Thrown, so
 * the webhook answers non-2xx and Stripe delivers the event again — a refund or
 * a dispute must not be dropped because the network was down for a second.
 */
export class PaymentSourceLookupFailed extends Error {
  constructor() {
    super("stripe_payment_source_lookup_failed");
    this.name = "PaymentSourceLookupFailed";
  }
}

/**
 * **Find the order or checkout a refund or dispute is about** (ADR
 * 20261009-stripe-reversals-reach-diveday).
 *
 * A `charge.refunded` or `charge.dispute.*` event names a PaymentIntent and the
 * connected account, nothing else of DiveDay's. The PaymentIntent is recorded on
 * the order (`invoice.paid`) and the checkout (`checkout.session.completed`) as
 * each settles, so this is ordinarily one indexed read. When neither carries it
 * — the event that settled it did not say — Stripe is asked once, and the
 * answer is written back so the next event is local again.
 *
 * **Scoped to the account the event came from.** A row belonging to another
 * connected account is never matched, whatever its PaymentIntent says: the
 * event's `account` is the only statement of whose money this is.
 */
export async function findStripePaymentTarget(
  db: DbExecutor,
  input: StripePaymentIntentRef,
  lookup: PaymentSourceLookup = paymentSourceLookupFromEnvironment(),
): Promise<StripePaymentTarget> {
  const local = await localStripePaymentTarget(db, input);
  if (local) return local;

  const source = await lookup.findSource(input.stripeAccountId, input.paymentIntentId);
  if (source.status === "failed") throw new PaymentSourceLookupFailed();

  if (source.status === "invoice") {
    const [found] = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.stripeInvoiceId, source.stripeInvoiceId),
          eq(orders.stripeAccountId, input.stripeAccountId),
        ),
      )
      .limit(1);
    // Matched by its invoice id, so never an order paid at the counter; the
    // narrowing is stated rather than asserted (ADR 20261009-counter-payments).
    const invoice = found ? stripeInvoiceOf(found) : null;
    if (found && invoice) {
      await recordOrderPaymentIntent(db, {
        stripeInvoiceId: invoice.stripeInvoiceId,
        paymentIntentId: input.paymentIntentId,
        expectedAccountId: input.stripeAccountId,
      });
      return { kind: "order", order: found };
    }
  }

  if (source.status === "checkout_session") {
    const [found] = await db
      .select()
      // diveday:any-checkout-purpose: a tip's session is found here too, and answered by checkoutTarget.
      .from(bookingCheckouts)
      .where(
        and(
          eq(bookingCheckouts.stripeSessionId, source.stripeSessionId),
          eq(bookingCheckouts.stripeAccountId, input.stripeAccountId),
        ),
      )
      .limit(1);
    if (found) {
      await recordCheckoutPaymentIntent(db, {
        stripeSessionId: found.stripeSessionId,
        paymentIntentId: input.paymentIntentId,
        expectedAccountId: input.stripeAccountId,
      });
      return checkoutTarget(found);
    }
  }

  // The shop's own till on the same Stripe account, or an account the lookup
  // cannot reach without a key: nothing DiveDay should record.
  log("stripe_payment_target.not_found", "info", {
    account: input.stripeAccountId,
    lookup: source.status,
  });
  return { kind: "none" };
}

export async function paymentSourceAhead(
  db: AppDb,
  input: StripePaymentIntentRef | null,
  lookup: PaymentSourceLookup,
): Promise<PaymentSourceLookup> {
  const source: PaymentSource =
    input && !(await localStripePaymentTarget(db, input))
      ? await lookup.findSource(input.stripeAccountId, input.paymentIntentId)
      : { status: "failed" };
  return { findSource: async () => source };
}

async function localStripePaymentTarget(
  db: DbExecutor,
  input: StripePaymentIntentRef,
): Promise<StripePaymentTarget | null> {
  const [order] = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.stripePaymentIntentId, input.paymentIntentId),
        eq(orders.stripeAccountId, input.stripeAccountId),
      ),
    )
    .limit(1);
  if (order) return { kind: "order", order };

  const [checkout] = await db
    .select()
    // diveday:any-checkout-purpose: a tip's charge is found here too, and answered by checkoutTarget.
    .from(bookingCheckouts)
    .where(
      and(
        eq(bookingCheckouts.stripePaymentIntentId, input.paymentIntentId),
        eq(bookingCheckouts.stripeAccountId, input.stripeAccountId),
      ),
    )
    .limit(1);
  return checkout ? checkoutTarget(checkout) : null;
}

/**
 * A fare's charge is the checkout's to reverse; a tip's is the tip's. They are
 * told apart here, once, so a tip refund can never reach the fare's refund
 * path and unpay a seat (ADR 20260726-post-trip-tipping).
 */
function checkoutTarget(checkout: BookingCheckout): StripePaymentTarget {
  return checkout.purpose === "fare" ? { kind: "checkout", checkout } : { kind: "tip", checkout };
}
