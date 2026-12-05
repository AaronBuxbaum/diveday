import { z } from "zod";
import { fromStripeAmountOrNull, toStripeAmount } from "./stripe-amounts";
import {
  type StripeRequest,
  stripeAnsweredStatus,
  stripeRefused,
  stripeRequest,
} from "./stripe-client";
import { type StripeKeySource, secretKeyForCall } from "./stripe-keys";
import { logStripeRequestThrew } from "./stripe-request-log";

/**
 * Hosted Stripe Checkout for pay-at-booking on a shop's connected account.
 * Every call carries a `Stripe-Account` header so the shop, not the platform,
 * is the merchant of record, through the SDK's request path in
 * ./stripe-client.ts (docs ADR 20260721-checkout-at-booking, ADR
 * 20261102-stripe-sdk-adapters). Payment truth only
 * ever comes from Stripe's own responses/webhooks, never from a return URL.
 */

/**
 * Stripe's `product_data[name]` limit. A description over it fails the whole
 * session creation, which on this path means a diver can't pay at all — so the
 * caller's composed label (a message-bundle string plus a shop-authored trip or
 * course title) is clamped rather than gambled on.
 */
const MAX_LINE_DESCRIPTION_LENGTH = 250;

/** A caller-composed line label, trimmed and clamped to what Stripe will accept. */
export function stripeLineDescription(value: string): string {
  return value.trim().slice(0, MAX_LINE_DESCRIPTION_LENGTH);
}

/** One priced line on the hosted page — the trip fee (quantity = party size) or one diver's gear. */
export type CheckoutLineItem = {
  description: string;
  unitAmountCents: number;
  quantity: number;
};

export type CreateCheckoutSessionRequest = {
  stripeAccountId: string;
  currency: string;
  /**
   * One or more priced lines: the trip-fee line always comes first (unit
   * amount = the per-diver charge, quantity = party size), followed by zero
   * or more single-quantity gear lines for divers who priced rental gear at
   * checkout (docs ADR 20260801-checkout-upsells-rental-gear). Never empty —
   * a checkout with nothing to charge simply doesn't run.
   */
  lineItems: CheckoutLineItem[];
  customerEmail: string;
  successUrl: string;
  cancelUrl: string;
  /**
   * Deterministic per-attempt key (`idempotencyKeyFor`,
   * src/db/money/payment-operations.ts) so a retry after a lost response converges
   * on the one Checkout session Stripe already created instead of minting a
   * second one (CR-005).
   */
  idempotencyKey: string;
  /**
   * A Stripe `PromotionCode` id (`promo_...`), already validated by the
   * caller against the specific trip it was issued for (docs ADR
   * 20260727-last-minute-fill-promos) — never a raw diver-typed code string.
   * Mutually exclusive with `allow_promotion_codes`, which this provider never
   * sets, precisely so a code can't be applied to an unrelated checkout.
   */
  promotionCode?: string;
  /**
   * A Stripe `Coupon` id (`...`) to apply instead of `promotionCode`, for the
   * one case a percent code cannot express: a session carrying a third-party
   * pass-through fee, where the discount has to be worked out against the
   * discountable lines only and handed over as a fixed amount
   * (`createSessionDiscount`, ./promotions.ts, issue #1019). Never both — the
   * caller picks one, and Stripe would apply both if given both.
   */
  promotionCouponId?: string;
  /**
   * When the hosted page stops being payable, if sooner than Stripe's 24-hour
   * default. Set for a session spending a capped discount's one-off coupon, so
   * an abandoned page holds the cap for minutes rather than a day. Stripe
   * refuses anything under 30 minutes out.
   */
  expiresAt?: Date;
  /** Opt-in Stripe Tax. When enabled, every line is tax-exclusive. */
  taxEnabled?: boolean;
};

export type CheckoutSessionSnapshot = {
  stripeSessionId: string;
  /** Stripe's session lifecycle: open (payable), complete, or expired. */
  stripeStatus: string;
  /** Stripe's payment state: paid, unpaid, or no_payment_required. */
  paymentStatus: string;
  checkoutUrl: string | null;
  /**
   * Stripe's own `amount_total` — what the session actually settled for, after
   * any discount it applied. Null when Stripe reports no total at all (an
   * unfinished session, an unusual payload): "no figure", never "zero money",
   * so a caller can fall back to the amounts it asked for instead of recording
   * a settlement that didn't happen.
   */
  amountTotalCents: number | null;
  /** Stripe's calculated tax total, or null before Stripe has enough evidence. */
  taxAmountCents: number | null;
  /**
   * The `cus_…` Stripe created for this session, or null when it created none.
   * Sessions go out with `customer_creation: "if_required"`, so an abandoned
   * session never has one and a settled (or attempted-settlement) one does:
   * null is a fact about the processor, not a missing read. Stored locally so
   * diver erasure can raise an obligation against a customer object that
   * actually exists (issue #1621).
   */
  stripeCustomerId: string | null;
  expiresAt: Date | null;
};

/**
 * Whether Stripe says this session is settled: nothing more will be collected
 * through it and the seats it covers are covered.
 *
 * `paid` is the ordinary answer. A session discounted to nothing (a 100% code,
 * or a fixed amount at or above the total) is a Stripe no-cost order: it takes
 * no card, makes no PaymentIntent, and completes with a zero `amount_total`.
 * Read as unsettled, that seat stays "unpaid" forever, the diver is emailed to
 * finish paying, and the dock asks for a fare the shop gave away. So a
 * **complete** session Stripe says needs no payment, with a total of exactly
 * zero, is settled too. Anything else is not: an open session, an async
 * payment still pending, or `no_payment_required` beside a non-zero or
 * missing total, which nothing DiveDay creates can produce.
 */
export function sessionIsSettled(session: {
  /** Stripe's `status`; undefined when the payload omits it (never for a no-cost order). */
  stripeStatus?: string | null;
  paymentStatus?: string | null;
  amountTotalCents?: number | null;
}): boolean {
  if (session.paymentStatus === "paid") return true;
  return (
    session.paymentStatus === "no_payment_required" &&
    session.stripeStatus === "complete" &&
    session.amountTotalCents === 0
  );
}

/** {@link sessionIsSettled} over Stripe's own field names, as a webhook payload carries them. */
export function stripeSessionIsSettled(session: {
  status?: string | null;
  payment_status?: string | null;
  amount_total?: number | null;
}): boolean {
  return sessionIsSettled({
    stripeStatus: session.status,
    paymentStatus: session.payment_status,
    amountTotalCents: session.amount_total,
  });
}

export type CreateCheckoutSessionResult =
  | ({ status: "created" } & CheckoutSessionSnapshot)
  | { status: "not_configured" }
  | { status: "failed" };

export type CheckoutSessionLookupResult =
  | { status: "ok"; session: CheckoutSessionSnapshot }
  | { status: "not_configured" }
  | { status: "failed" };

export type RefundCheckoutResult = {
  /**
   * `unanswered`: the refund request went out and no answer came back (a
   * timeout, a reset connection, a body that never arrived), so Stripe may
   * have made it. Never `failed`, which a caller may safely retry: see
   * `UNANSWERED_BY_STRIPE` in `src/db/money/payment-operations.ts`.
   */
  status: "refunded" | "not_configured" | "not_refundable" | "failed" | "unanswered";
  refundId?: string;
};

export interface CheckoutProvider {
  createCheckoutSession(
    request: CreateCheckoutSessionRequest,
  ): Promise<CreateCheckoutSessionResult>;
  retrieveCheckoutSession(
    stripeAccountId: string,
    stripeSessionId: string,
  ): Promise<CheckoutSessionLookupResult>;
  /**
   * Refund a completed checkout on the shop's connected account. `amountCents`
   * refunds that much (a partial refund); omitted refunds the full charge.
   * `not_refundable` means the session never captured a payment intent — there
   * is nothing to reverse, so staff owe the diver nothing through Stripe.
   *
   * `idempotencyKey` — see CreateCheckoutSessionRequest; a retry of the *same*
   * refund attempt converges on one Stripe refund. It is the caller's, not
   * derived here from the payment intent: one payment intent covers a whole
   * party, so two party members each cancelling for the same amount are two
   * distinct refunds that a derived key would silently collapse into one,
   * paying only the first diver back (PAY-C1).
   */
  refundCheckoutSession(
    stripeAccountId: string,
    stripeSessionId: string,
    idempotencyKey: string,
    amountCents?: number,
  ): Promise<RefundCheckoutResult>;
}

type Fetch = typeof fetch;

const sessionResponseSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  payment_status: z.string(),
  url: z.string().url().nullable().optional(),
  amount_total: z.number().int().nullable(),
  // The unit every amount on the session counts in (./stripe-amounts.ts).
  currency: z.string().min(3).max(3).nullable().optional(),
  total_details: z
    .object({ amount_tax: z.number().int().nonnegative().nullable().optional() })
    .nullable()
    .optional(),
  expires_at: z.number().int().optional(),
  payment_intent: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
  // Same string-or-expanded-object shape as `payment_intent`, and nullable for
  // the same reason it is in Stripe's own payload: `customer_creation:
  // "if_required"` leaves it null on a session nobody paid.
  customer: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
});

const refundResponseSchema = z.object({ id: z.string().min(1) });

function paymentIntentIdOf(body: z.infer<typeof sessionResponseSchema>): string | null {
  const paymentIntent = body.payment_intent;
  if (!paymentIntent) return null;
  return typeof paymentIntent === "string" ? paymentIntent : paymentIntent.id;
}

function customerIdOf(body: z.infer<typeof sessionResponseSchema>): string | null {
  const customer = body.customer;
  if (!customer) return null;
  return typeof customer === "string" ? customer : customer.id;
}

function toSnapshot(body: z.infer<typeof sessionResponseSchema>): CheckoutSessionSnapshot {
  return {
    stripeSessionId: body.id,
    stripeStatus: body.status,
    paymentStatus: body.payment_status,
    checkoutUrl: body.url ?? null,
    amountTotalCents: fromStripeAmountOrNull(body.amount_total, body.currency),
    taxAmountCents: fromStripeAmountOrNull(body.total_details?.amount_tax, body.currency),
    stripeCustomerId: customerIdOf(body),
    expiresAt: body.expires_at ? new Date(body.expires_at * 1000) : null,
  };
}

function stripeCheckoutProvider(config: StripeKeySource, fetchImpl: Fetch): CheckoutProvider {
  /** One request on the shop's connected account, with the key chosen for it. */
  async function onAccount(
    stripeAccountId: string,
    request: Omit<StripeRequest, "stripeAccount">,
  ): Promise<unknown> {
    const secretKey = await secretKeyForCall(config, stripeAccountId);
    return stripeRequest(secretKey, fetchImpl, { ...request, stripeAccount: stripeAccountId });
  }

  return {
    async createCheckoutSession(request) {
      if (request.lineItems.length === 0) return { status: "failed" };
      try {
        const form = new URLSearchParams({
          mode: "payment",
          success_url: request.successUrl,
          cancel_url: request.cancelUrl,
          customer_email: request.customerEmail,
        });
        if (request.taxEnabled) {
          form.set("automatic_tax[enabled]", "true");
          // Stripe Tax needs a customer location. Checkout collects the
          // billing address when this is required, so the tax line is based on
          // a stated address rather than an unavailable server-side guess.
          form.set("billing_address_collection", "required");
        }
        request.lineItems.forEach((line, index) => {
          form.set(`line_items[${index}][price_data][currency]`, request.currency);
          form.set(`line_items[${index}][price_data][product_data][name]`, line.description);
          form.set(
            `line_items[${index}][price_data][unit_amount]`,
            String(toStripeAmount(line.unitAmountCents, request.currency)),
          );
          if (request.taxEnabled) {
            form.set(`line_items[${index}][price_data][tax_behavior]`, "exclusive");
          }
          form.set(`line_items[${index}][quantity]`, String(line.quantity));
        });
        if (request.expiresAt) {
          form.set("expires_at", String(Math.floor(request.expiresAt.getTime() / 1000)));
        }
        if (request.promotionCouponId) {
          form.set("discounts[0][coupon]", request.promotionCouponId);
        } else if (request.promotionCode) {
          form.set("discounts[0][promotion_code]", request.promotionCode);
        }
        const body = sessionResponseSchema.safeParse(
          await onAccount(request.stripeAccountId, {
            method: "POST",
            path: "/v1/checkout/sessions",
            params: form,
            idempotencyKey: request.idempotencyKey,
          }),
        );
        if (!body.success) return { status: "failed" };
        return { status: "created", ...toSnapshot(body.data) };
      } catch (error) {
        if (stripeAnsweredStatus(error) === null) {
          logStripeRequestThrew("create_checkout_session", error);
        }
        return { status: "failed" };
      }
    },

    async retrieveCheckoutSession(stripeAccountId, stripeSessionId) {
      try {
        const body = sessionResponseSchema.safeParse(
          await onAccount(stripeAccountId, {
            method: "GET",
            path: `/v1/checkout/sessions/${encodeURIComponent(stripeSessionId)}`,
          }),
        );
        if (!body.success) return { status: "failed" };
        return { status: "ok", session: toSnapshot(body.data) };
      } catch (error) {
        if (stripeAnsweredStatus(error) === null) {
          logStripeRequestThrew("retrieve_checkout_session", error);
        }
        return { status: "failed" };
      }
    },

    async refundCheckoutSession(stripeAccountId, stripeSessionId, idempotencyKey, amountCents) {
      // Flips the moment the refund POST is dispatched: a throw before it is a
      // lookup that moved no money, a throw after it may be a refund Stripe made.
      let refundSent = false;
      try {
        // The session id alone can't be refunded — the money lives on its
        // payment intent, so expand it, then reverse that. Same shape as
        // invoicing.ts refundInvoice.
        const body = sessionResponseSchema.safeParse(
          await onAccount(stripeAccountId, {
            method: "GET",
            path: `/v1/checkout/sessions/${encodeURIComponent(stripeSessionId)}?expand[]=payment_intent`,
          }),
        );
        if (!body.success) return { status: "failed" };
        const paymentIntentId = paymentIntentIdOf(body.data);
        if (!paymentIntentId) return { status: "not_refundable" };

        const form = new URLSearchParams({ payment_intent: paymentIntentId });
        if (amountCents !== undefined) {
          const currency = body.data.currency;
          form.set(
            "amount",
            String(currency ? toStripeAmount(amountCents, currency) : amountCents),
          );
        }
        // The caller's per-attempt key, passed through untouched: a retry of
        // one attempt converges on the refund Stripe already issued, while two
        // *different* refunds against the same payment intent (a party where
        // two divers each cancel for the same amount) stay two refunds. A key
        // derived here from the payment intent and amount could not tell those
        // apart — Stripe would replay the first refund and both local rows
        // would claim money that moved once (PAY-C1).
        refundSent = true;
        const refund = refundResponseSchema.safeParse(
          await onAccount(stripeAccountId, {
            method: "POST",
            path: "/v1/refunds",
            params: form,
            idempotencyKey,
          }),
        );
        return refund.success
          ? { status: "refunded", refundId: refund.data.id }
          : { status: "failed" };
      } catch (error) {
        // Only Stripe's own refusal (a 4xx with its envelope, not a 409) says
        // nothing moved. Silence, a 5xx, a 409 or a gateway's error after the
        // refund went out may follow a refund made (`stripeRefused`).
        if (stripeAnsweredStatus(error) === null) {
          logStripeRequestThrew("refund_checkout_session", error);
        }
        return { status: refundSent && !stripeRefused(error) ? "unanswered" : "failed" };
      }
    },
  };
}

const disabledCheckoutProvider: CheckoutProvider = {
  async createCheckoutSession() {
    return { status: "not_configured" };
  },
  async retrieveCheckoutSession() {
    return { status: "not_configured" };
  },
  async refundCheckoutSession() {
    return { status: "not_configured" };
  },
};

/**
 * The provider over a key source, or the one that answers `not_configured` when
 * there is none. The key source is built in `src/db/money/stripe-providers.ts`
 * (`checkoutProviderFromEnvironment`), because choosing a key reads who holds the
 * connected account, and that is a database read this layer does not make.
 */
export function checkoutProviderFor(
  keys: StripeKeySource | null,
  fetchImpl: Fetch = fetch,
): CheckoutProvider {
  return keys ? stripeCheckoutProvider(keys, fetchImpl) : disabledCheckoutProvider;
}
