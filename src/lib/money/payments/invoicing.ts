import { z } from "zod";
import { fromStripeAmount, toStripeAmount } from "./stripe-amounts";
import {
  type StripeRequest,
  stripeAnsweredStatus,
  stripeRefused,
  stripeRequest,
} from "./stripe-client";
import { type StripeKeySource, secretKeyForCall } from "./stripe-keys";
import { logStripeRequestThrew } from "./stripe-request-log";

/**
 * Order/invoice creation on a shop's connected Stripe account. Every call
 * carries a `Stripe-Account` header so the shop, not the platform, is the
 * merchant of record (docs ADR 20260719-stripe-connect-orders), through the
 * SDK's request path in ./stripe-client.ts (ADR 20261102-stripe-sdk-adapters).
 */

export type InvoiceLineItem = {
  description: string;
  quantity: number;
  unitAmountCents: number;
};

/** A billing location Stripe Tax can use for a staff-created invoice. */
export type InvoiceCustomerAddress = {
  line1: string;
  line2?: string;
  city: string;
  state?: string;
  postalCode: string;
  country: string;
};

/**
 * Stripe needs a recognized customer location before it can finalize a
 * tax-enabled invoice. Keep the validation shared by the provider and domain
 * caller so a direct caller cannot bypass the form's location requirement.
 */
export function isUsableInvoiceCustomerAddress(
  address: InvoiceCustomerAddress | undefined,
): address is InvoiceCustomerAddress {
  if (!address) return false;
  const country = address.country.trim();
  return (
    /^[A-Za-z]{2}$/.test(country) &&
    address.line1.trim().length > 0 &&
    address.line1.length <= 200 &&
    (address.line2?.length ?? 0) <= 200 &&
    address.city.trim().length > 0 &&
    address.city.length <= 100 &&
    (address.state?.length ?? 0) <= 100 &&
    address.postalCode.trim().length > 0 &&
    address.postalCode.length <= 30
  );
}

export type CreateInvoiceRequest = {
  stripeAccountId: string;
  customerEmail: string;
  customerName: string;
  currency: string;
  lineItems: InvoiceLineItem[];
  /** Days a diver has to pay before the invoice is overdue; Stripe requires this for `send_invoice`. */
  daysUntilDue?: number;
  /**
   * Whether Stripe emails the invoice once it is finalized. Defaults to true:
   * staff raise an invoice so the diver receives it. A diver buying online is
   * already looking at the hosted page, and an email to whatever address a
   * public form was given would let anyone make the shop's Stripe account
   * write to a stranger, so that path passes false.
   */
  sendEmail?: boolean;
  /** Opt-in Stripe Tax. When enabled, every invoice item is tax-exclusive. */
  taxEnabled?: boolean;
  /** Sent to Stripe's Customer object for tax calculation; never stored locally. */
  customerAddress?: InvoiceCustomerAddress;
  /**
   * Deterministic per-attempt key (`idempotencyKeyFor`,
   * src/db/money/payment-operations.ts). Invoice creation is several POSTs
   * (customer, invoiceitem(s), invoice, finalize) — each gets its own
   * `:step` suffix so a retry replays each step against the same Stripe
   * object it created the first time, never a second customer/item/invoice
   * (CR-005).
   */
  idempotencyKey: string;
};

export type CreatedInvoice = {
  stripeCustomerId: string;
  stripeInvoiceId: string;
  /** Stripe's own invoice status right after finalize — usually "open", but "paid" for a zero-total invoice. */
  stripeStatus: string;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  totalCents: number;
  taxCents: number;
};

export type CreateInvoiceResult =
  | ({ status: "created" } & CreatedInvoice)
  | { status: "not_configured" }
  | { status: "failed" }
  /** The invoice POST went out and no answer came back; it may exist. */
  | { status: "unanswered" };

export type InvoiceSnapshot = {
  status: string;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  amountPaidCents: number;
  totalCents: number;
  taxCents: number;
};

export type InvoiceLookupResult =
  | { status: "ok"; invoice: InvoiceSnapshot }
  | { status: "not_configured" }
  | { status: "failed" };

export type VoidInvoiceResult = { status: "voided" | "not_configured" | "failed" };
/**
 * - `paid` — Stripe now holds the invoice as paid outside Stripe and will not
 *   ask the diver for it again.
 * - `refused` — Stripe answered with an error of its own (a 4xx carrying its
 *   error envelope), so it did not mark the invoice; most often the diver paid
 *   it online in the meantime.
 * - `unknown` — no answer to trust: the call threw, timed out, or came back
 *   5xx or without Stripe's envelope. Stripe may have marked the invoice, so a
 *   caller must not act as though it refused.
 */
export type MarkInvoicePaidResult = {
  status: "paid" | "not_configured" | "refused" | "unknown";
};

/**
 * How long the out-of-band mark waits for Stripe. Well under the counter
 * claim's horizon (`PAYMENT_CLAIM_STALE_AFTER_MS`, five minutes), so a call is over before a
 * second tap can retake the claim it is answering for.
 */
const MARK_PAID_TIMEOUT_MS = 30_000;

export type ResendInvoiceResult = { status: "sent" | "not_configured" | "failed" };
export type RefundInvoiceResult = {
  /**
   * `unanswered`: the refund went out and no answer came back, so Stripe may
   * have made it; never retried as if `failed` (`UNANSWERED_BY_STRIPE`).
   */
  status: "refunded" | "not_configured" | "not_refundable" | "failed" | "unanswered";
  refundId?: string;
  /**
   * What Stripe says it actually reversed, in minor units — read back off the
   * refund object rather than echoed from the request. A caller must record
   * *this*, not the amount it asked for: Stripe is the authority on what
   * moved, and it is the only party that can see refunds this app did not
   * make (a dispute, a reversal from the Stripe dashboard).
   */
  amountCents?: number;
};

export interface InvoicingProvider {
  createInvoice(request: CreateInvoiceRequest): Promise<CreateInvoiceResult>;
  voidInvoice(stripeAccountId: string, stripeInvoiceId: string): Promise<VoidInvoiceResult>;
  /**
   * Marks an open invoice paid out of band: the money came at the counter, in
   * cash or on the shop's own card machine (fourth UX review, item 19). Stripe
   * stops collecting it, so the diver's hosted invoice reads paid and no
   * reminder asks them a second time.
   */
  markInvoicePaidOutOfBand(
    stripeAccountId: string,
    stripeInvoiceId: string,
    /** One per order, so a retaken claim replays the first call rather than re-issuing it. */
    idempotencyKey: string,
  ): Promise<MarkInvoicePaidResult>;
  /**
   * Re-sends the email for an invoice already created and finalized (the
   * same `/send` call `createInvoice` makes best-effort on the way out) —
   * the Today queue's "resend invoice" row acts on an existing invoice, it
   * never creates a second one.
   */
  resendInvoice(stripeAccountId: string, stripeInvoiceId: string): Promise<ResendInvoiceResult>;
  /**
   * `idempotencyKey` — see CreateInvoiceRequest; a retry converges on one
   * Stripe refund.
   *
   * `amountCents` omitted reverses the whole captured amount, exactly as
   * before. Given, it reverses that much and leaves the rest — the same
   * optional-amount contract `refundCheckoutSession` already has, and the
   * reason the two now read alike (issue #699). The key is never derived
   * from the amount: two genuine part-refunds of the same size are two
   * refunds, not one retried (PAY-C1).
   */
  refundInvoice(
    stripeAccountId: string,
    stripeInvoiceId: string,
    idempotencyKey: string,
    amountCents?: number,
  ): Promise<RefundInvoiceResult>;
  retrieveInvoice(stripeAccountId: string, stripeInvoiceId: string): Promise<InvoiceLookupResult>;
}

type Fetch = typeof fetch;

const customerResponseSchema = z.object({ id: z.string().min(1) });
const invoiceResponseSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  hosted_invoice_url: z.string().url().nullable().optional(),
  invoice_pdf: z.string().url().nullable().optional(),
  total: z.number().int(),
  amount_paid: z.number().int().optional(),
  // The unit every amount on the invoice counts in (./stripe-amounts.ts).
  currency: z.string().min(3).max(3).nullable().optional(),
  total_tax_amounts: z
    .array(z.object({ amount: z.number().int().nonnegative() }))
    .nullable()
    .optional(),
  // Preview API versions have exposed the same evidence under `total_taxes`.
  // Accept it as a compatibility fallback while preferring the stable field.
  total_taxes: z
    .array(z.object({ amount: z.number().int().nonnegative() }))
    .nullable()
    .optional(),
  payment_intent: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
  /**
   * The current shape of "which charge paid this invoice". Stripe moved the
   * payment off the Invoice object and into a list of `invoice_payment`
   * records; `payment_intent` above is the older spelling, kept because this
   * repo sends no `Stripe-Version` header (see `stripe-api-version.test.ts`),
   * so which of the two an account returns depends on the API version that
   * account defaults to. Accept either rather than betting on one.
   */
  payments: z
    .object({
      data: z
        .array(
          z.object({
            is_default: z.boolean().optional(),
            status: z.string().optional(),
            payment: z
              .object({ payment_intent: z.string().min(1).nullable().optional() })
              .nullable()
              .optional(),
          }),
        )
        .default([]),
    })
    .nullable()
    .optional(),
});

/**
 * The payment intent that actually paid an invoice, under either shape.
 *
 * Prefers the invoice-payments list — it is what a current account returns,
 * and it is the only one that survives once the legacy field is gone — and
 * falls back to the flat field for an account still pinned to an older
 * version. Within the list, the settled default payment wins, then any settled one, then the default:
 * an invoice can carry several attempts, and refunding a failed one is not a
 * refund.
 *
 * Returning `null` here means genuinely nothing to refund. That distinction
 * matters because the caller turns it into `not_refundable`, which staff read
 * as "Stripe says there is no money here" — so it must never be the answer to
 * "we looked in the wrong field".
 */
function paidPaymentIntentId(
  invoice: Pick<z.infer<typeof invoiceResponseSchema>, "payments" | "payment_intent">,
): string | null {
  const payments = invoice.payments?.data ?? [];
  const settled =
    payments.find(
      (payment) =>
        payment.is_default && payment.status === "paid" && payment.payment?.payment_intent,
    ) ??
    payments.find((payment) => payment.status === "paid" && payment.payment?.payment_intent) ??
    payments.find((payment) => payment.is_default && payment.payment?.payment_intent) ??
    payments.find((payment) => payment.payment?.payment_intent);
  if (settled?.payment?.payment_intent) return settled.payment.payment_intent;

  const legacy = invoice.payment_intent;
  if (typeof legacy === "string") return legacy;
  return legacy?.id ?? null;
}

const invoicePaymentFieldsSchema = invoiceResponseSchema.pick({
  payment_intent: true,
  payments: true,
});

/**
 * The PaymentIntent a raw Invoice object (a webhook's `data.object`) says paid
 * it, under either shape {@link paidPaymentIntentId} reads — or null when the
 * body carries neither, which a webhook body may: Stripe can leave the
 * `payments` list out of an event. The webhook records it on the order so a
 * later refund or dispute naming only the PaymentIntent finds its way back
 * (ADR 20261009-stripe-reversals-reach-diveday).
 */
export function invoicePaymentIntentId(invoice: unknown): string | null {
  const parsed = invoicePaymentFieldsSchema.safeParse(invoice);
  return parsed.success ? paidPaymentIntentId(parsed.data) : null;
}

function taxCentsOf(invoice: z.infer<typeof invoiceResponseSchema>): number {
  const amounts = invoice.total_tax_amounts ?? invoice.total_taxes ?? [];
  return fromStripe(
    amounts.reduce((total, entry) => total + entry.amount, 0),
    invoice.currency,
  );
}

/** A Stripe figure in DiveDay's stored unit; as given when Stripe named no currency. */
function fromStripe(amount: number, currency: string | null | undefined): number {
  return currency ? fromStripeAmount(amount, currency) : amount;
}

// `amount` is a non-negative **integer** count of minor units, matching every
// other amount this file parses. It is not pedantry: `refundOrder` hands this
// figure to `applyOrderUpdate` as the `reverseCents` delta, and a bare
// `z.number()` accepts a negative one — which subtracts through the clamp,
// *raising* `amount_paid_cents` above what the order ever held and *lowering*
// `refunded_cents`. A fractional one writes a non-integer into an integer
// column. Refusing it here means a malformed provider response fails the parse
// and lands on `failed`, where a caller can see it, rather than silently
// corrupting the ledger (CodeRabbit review on PR #949).
const refundResponseSchema = z.object({
  id: z.string().min(1),
  amount: z.number().int().nonnegative().optional(),
  currency: z.string().min(3).max(3).nullable().optional(),
});

function toCreatedInvoice(body: z.infer<typeof invoiceResponseSchema>, stripeCustomerId: string) {
  return {
    stripeCustomerId,
    stripeInvoiceId: body.id,
    stripeStatus: body.status,
    hostedInvoiceUrl: body.hosted_invoice_url ?? null,
    invoicePdfUrl: body.invoice_pdf ?? null,
    totalCents: fromStripe(body.total, body.currency),
    taxCents: taxCentsOf(body),
  };
}

function stripeInvoicingProvider(config: StripeKeySource, fetchImpl: Fetch): InvoicingProvider {
  /** One request on the shop's connected account, with the key chosen for it. */
  async function onAccount(
    stripeAccountId: string,
    request: Omit<StripeRequest, "stripeAccount">,
  ): Promise<unknown> {
    const secretKey = await secretKeyForCall(config, stripeAccountId);
    return stripeRequest(secretKey, fetchImpl, { ...request, stripeAccount: stripeAccountId });
  }
  const post = (
    stripeAccountId: string,
    path: string,
    params: URLSearchParams,
    idempotencyKey?: string,
    timeoutMs?: number,
  ) =>
    onAccount(stripeAccountId, {
      method: "POST",
      path: `/v1${path}`,
      params,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    });

  return {
    async createInvoice(request) {
      if (request.taxEnabled && !isUsableInvoiceCustomerAddress(request.customerAddress)) {
        return { status: "failed" };
      }
      // Flips once the invoice POST is dispatched: before it only a customer and
      // draft items can exist, which bill nobody; after it an invoice may.
      let invoiceSent = false;
      try {
        const key = request.idempotencyKey;
        const customerForm = new URLSearchParams({
          email: request.customerEmail,
          name: request.customerName,
        });
        const address = request.customerAddress;
        if (address) {
          customerForm.set("address[line1]", address.line1.trim());
          if (address.line2?.trim()) customerForm.set("address[line2]", address.line2.trim());
          customerForm.set("address[city]", address.city.trim());
          if (address.state?.trim()) customerForm.set("address[state]", address.state.trim());
          customerForm.set("address[postal_code]", address.postalCode.trim());
          customerForm.set("address[country]", address.country.trim().toUpperCase());
        }
        if (request.taxEnabled) customerForm.set("tax[validate_location]", "immediately");
        const customerBody = customerResponseSchema.safeParse(
          await post(request.stripeAccountId, "/customers", customerForm, `${key}:customer`),
        );
        if (!customerBody.success) return { status: "failed" };
        const stripeCustomerId = customerBody.data.id;

        for (const [index, item] of request.lineItems.entries()) {
          await post(
            request.stripeAccountId,
            "/invoiceitems",
            new URLSearchParams({
              customer: stripeCustomerId,
              currency: request.currency,
              description: item.description,
              quantity: String(item.quantity),
              unit_amount: String(toStripeAmount(item.unitAmountCents, request.currency)),
              ...(request.taxEnabled ? { tax_behavior: "exclusive" } : {}),
            }),
            `${key}:item:${index}`,
          );
        }

        invoiceSent = true;
        const invoiceBody = invoiceResponseSchema.safeParse(
          await post(
            request.stripeAccountId,
            "/invoices",
            new URLSearchParams({
              customer: stripeCustomerId,
              collection_method: "send_invoice",
              days_until_due: String(request.daysUntilDue ?? 7),
              auto_advance: "false",
              ...(request.taxEnabled ? { "automatic_tax[enabled]": "true" } : {}),
            }),
            `${key}:invoice`,
          ),
        );
        if (!invoiceBody.success) return { status: "failed" };

        const finalizeBody = invoiceResponseSchema.safeParse(
          await post(
            request.stripeAccountId,
            `/invoices/${invoiceBody.data.id}/finalize`,
            new URLSearchParams(),
            `${key}:finalize`,
          ),
        );
        if (!finalizeBody.success) return { status: "failed" };

        // Best-effort: staff can still share hosted_invoice_url if Stripe's own send fails.
        if (request.sendEmail !== false) {
          await post(
            request.stripeAccountId,
            `/invoices/${finalizeBody.data.id}/send`,
            new URLSearchParams(),
            `${key}:send`,
          ).catch(() => undefined);
        }

        return { status: "created", ...toCreatedInvoice(finalizeBody.data, stripeCustomerId) };
      } catch (error) {
        if (stripeAnsweredStatus(error) === null) logStripeRequestThrew("create_invoice", error);
        // Once the invoice went out, only Stripe's own refusal says it billed
        // nobody; a 5xx, a 409 or a gateway's error may follow an invoice made.
        return invoiceSent && !stripeRefused(error)
          ? { status: "unanswered" }
          : { status: "failed" };
      }
    },

    async voidInvoice(stripeAccountId, stripeInvoiceId) {
      try {
        await post(stripeAccountId, `/invoices/${stripeInvoiceId}/void`, new URLSearchParams());
        return { status: "voided" };
      } catch (error) {
        if (stripeAnsweredStatus(error) === null) logStripeRequestThrew("void_invoice", error);
        return { status: "failed" };
      }
    },

    async markInvoicePaidOutOfBand(stripeAccountId, stripeInvoiceId, idempotencyKey) {
      try {
        await post(
          stripeAccountId,
          `/invoices/${stripeInvoiceId}/pay`,
          new URLSearchParams({ paid_out_of_band: "true" }),
          idempotencyKey,
          MARK_PAID_TIMEOUT_MS,
        );
        return { status: "paid" };
      } catch (error) {
        if (stripeRefused(error)) return { status: "refused" };
        if (stripeAnsweredStatus(error) === null) {
          logStripeRequestThrew("mark_invoice_paid_out_of_band", error);
        }
        return { status: "unknown" };
      }
    },

    async resendInvoice(stripeAccountId, stripeInvoiceId) {
      try {
        await post(stripeAccountId, `/invoices/${stripeInvoiceId}/send`, new URLSearchParams());
        return { status: "sent" };
      } catch (error) {
        if (stripeAnsweredStatus(error) === null) logStripeRequestThrew("resend_invoice", error);
        return { status: "failed" };
      }
    },

    async refundInvoice(stripeAccountId, stripeInvoiceId, idempotencyKey, amountCents) {
      // As `refundCheckoutSession`: no answer after the refund POST may be money moved.
      let refundSent = false;
      try {
        // No `expand[]=payment_intent`. That parameter is not merely
        // redundant on a current account — Stripe rejects the whole request
        // with `parameter_unknown` ("This property cannot be expanded"), so
        // the invoice never came back and a staff refund died as a bare
        // `failed` with no money moved and nothing naming the cause. Both
        // shapes carry the intent *id* unexpanded, which is all a refund
        // needs, so ask for the plain object.
        const invoiceBody = invoiceResponseSchema.safeParse(
          await onAccount(stripeAccountId, {
            method: "GET",
            path: `/v1/invoices/${stripeInvoiceId}`,
          }),
        );
        if (!invoiceBody.success) return { status: "failed" };
        const paymentIntentId = paidPaymentIntentId(invoiceBody.data);
        if (!paymentIntentId) return { status: "not_refundable" };

        const form = new URLSearchParams({ payment_intent: paymentIntentId });
        // Only when asked. Stripe reads an absent `amount` as "all of it",
        // and sending the full figure explicitly would be a different
        // request that Stripe could reject on a rounding disagreement —
        // the same reason `refundCheckoutSession` omits it too.
        if (amountCents !== undefined) {
          const currency = invoiceBody.data.currency;
          form.set(
            "amount",
            String(currency ? toStripeAmount(amountCents, currency) : amountCents),
          );
        }
        refundSent = true;
        const body = refundResponseSchema.safeParse(
          await post(stripeAccountId, "/refunds", form, idempotencyKey),
        );
        return body.success
          ? {
              status: "refunded",
              refundId: body.data.id,
              amountCents:
                body.data.amount === undefined
                  ? undefined
                  : fromStripe(body.data.amount, body.data.currency),
            }
          : { status: "failed" };
      } catch (error) {
        if (stripeAnsweredStatus(error) === null) logStripeRequestThrew("refund_invoice", error);
        return { status: refundSent && !stripeRefused(error) ? "unanswered" : "failed" };
      }
    },

    async retrieveInvoice(stripeAccountId, stripeInvoiceId) {
      try {
        const body = invoiceResponseSchema.safeParse(
          await onAccount(stripeAccountId, {
            method: "GET",
            path: `/v1/invoices/${stripeInvoiceId}`,
          }),
        );
        if (!body.success) return { status: "failed" };
        return {
          status: "ok",
          invoice: {
            status: body.data.status,
            hostedInvoiceUrl: body.data.hosted_invoice_url ?? null,
            invoicePdfUrl: body.data.invoice_pdf ?? null,
            amountPaidCents: fromStripe(body.data.amount_paid ?? 0, body.data.currency),
            totalCents: fromStripe(body.data.total, body.data.currency),
            taxCents: taxCentsOf(body.data),
          },
        };
      } catch (error) {
        if (stripeAnsweredStatus(error) === null) logStripeRequestThrew("retrieve_invoice", error);
        return { status: "failed" };
      }
    },
  };
}

const disabledInvoicingProvider: InvoicingProvider = {
  async createInvoice() {
    return { status: "not_configured" };
  },
  async voidInvoice() {
    return { status: "not_configured" };
  },
  async markInvoicePaidOutOfBand() {
    return { status: "not_configured" };
  },
  async resendInvoice() {
    return { status: "not_configured" };
  },
  async refundInvoice() {
    return { status: "not_configured" };
  },
  async retrieveInvoice() {
    return { status: "not_configured" };
  },
};

/**
 * The provider over a key source, or the one that answers `not_configured` when
 * there is none. The key source is built in `src/db/money/stripe-providers.ts`
 * (`invoicingProviderFromEnvironment`), because choosing a key reads who holds the
 * connected account, and that is a database read this layer does not make.
 */
export function invoicingProviderFor(
  keys: StripeKeySource | null,
  fetchImpl: Fetch = fetch,
): InvoicingProvider {
  return keys ? stripeInvoicingProvider(keys, fetchImpl) : disabledInvoicingProvider;
}
