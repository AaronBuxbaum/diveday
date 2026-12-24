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

type InvoiceLineItem = {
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

/** Stripe needs a recognized location to finalize a tax-enabled invoice; shared so no caller bypasses it. */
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
   * Whether Stripe emails the finalized invoice. Online checkout passes false: a
   * public form's address must not let anyone make the shop's Stripe write to a stranger.
   */
  sendEmail?: boolean;
  /** Opt-in Stripe Tax. When enabled, `taxInclusive` says whether the item prices already hold it. */
  taxEnabled?: boolean;
  taxInclusive?: boolean;
  /** Sent to Stripe's Customer object for tax calculation; never stored locally. */
  customerAddress?: InvoiceCustomerAddress;
  /** Per-attempt key (`idempotencyKeyFor`); each POST gets a `:step` suffix so a retry replays, never duplicates. */
  idempotencyKey: string;
};

type CreatedInvoice = {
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

type InvoiceSnapshot = {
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
type MarkInvoicePaidResult = {
  status: "paid" | "not_configured" | "refused" | "unknown";
};

/** Well under `PAYMENT_CLAIM_STALE_AFTER_MS`, so a call ends before a second tap can retake the claim. */
const MARK_PAID_TIMEOUT_MS = 30_000;

export type ResendInvoiceResult = { status: "sent" | "not_configured" | "failed" };
export type RefundInvoiceResult = {
  /**
   * `unanswered`: the refund went out and no answer came back, so Stripe may
   * have made it; never retried as if `failed` (`UNANSWERED_BY_STRIPE`).
   */
  status: "refunded" | "not_configured" | "not_refundable" | "failed" | "unanswered";
  refundId?: string;
  /** What Stripe says it reversed, read off the refund object; record this, not the request. */
  amountCents?: number;
};

export interface InvoicingProvider {
  createInvoice(request: CreateInvoiceRequest): Promise<CreateInvoiceResult>;
  voidInvoice(stripeAccountId: string, stripeInvoiceId: string): Promise<VoidInvoiceResult>;
  /** Marks an open invoice paid out of band (cash, the shop's card machine), so Stripe stops collecting. */
  markInvoicePaidOutOfBand(
    stripeAccountId: string,
    stripeInvoiceId: string,
    /** One per order, so a retaken claim replays the first call rather than re-issuing it. */
    idempotencyKey: string,
  ): Promise<MarkInvoicePaidResult>;
  /** Re-sends an existing invoice's email; never creates a second invoice. */
  resendInvoice(stripeAccountId: string, stripeInvoiceId: string): Promise<ResendInvoiceResult>;
  /**
  /**
   * A retry converges on one refund. Omitted `amountCents` reverses everything.
   * The key is never derived from the amount: two equal part-refunds are two (PAY-C1).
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
   * The current "which charge paid this invoice"; `payment_intent` is the older
   * spelling. No `Stripe-Version` is pinned, so accept either.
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
 * The payment intent that paid an invoice, under either shape: the list first,
 * settled default then any settled then default. `null` means genuinely nothing
 * to refund (staff read it as "no money here"), never a missed field.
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

// `amount` is a non-negative integer in minor units: a negative one would raise
// `amount_paid_cents` through the clamp, so a malformed response fails as `failed`.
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

/** The requests one shop's connected account takes, signed with the key chosen for it. */
function accountCalls(config: StripeKeySource, fetchImpl: Fetch) {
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
  return { onAccount, post };
}

type AccountCalls = ReturnType<typeof accountCalls>;

/** The Stripe customer an invoice bills, with the address Stripe Tax reads. */
function invoiceCustomerForm(request: CreateInvoiceRequest): URLSearchParams {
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
  return customerForm;
}

async function createStripeInvoice(
  calls: AccountCalls,
  request: CreateInvoiceRequest,
): Promise<CreateInvoiceResult> {
  if (request.taxEnabled && !isUsableInvoiceCustomerAddress(request.customerAddress)) {
    return { status: "failed" };
  }
  // Flips once the invoice POST is dispatched: before it only a customer and
  // draft items can exist, which bill nobody; after it an invoice may.
  let invoiceSent = false;
  try {
    const key = request.idempotencyKey;
    const customerBody = customerResponseSchema.safeParse(
      await calls.post(
        request.stripeAccountId,
        "/customers",
        invoiceCustomerForm(request),
        `${key}:customer`,
      ),
    );
    if (!customerBody.success) return { status: "failed" };
    const stripeCustomerId = customerBody.data.id;

    for (const [index, item] of request.lineItems.entries()) {
      await calls.post(
        request.stripeAccountId,
        "/invoiceitems",
        new URLSearchParams({
          customer: stripeCustomerId,
          currency: request.currency,
          description: item.description,
          quantity: String(item.quantity),
          unit_amount: String(toStripeAmount(item.unitAmountCents, request.currency)),
          ...(request.taxEnabled
            ? { tax_behavior: request.taxInclusive ? "inclusive" : "exclusive" }
            : {}),
        }),
        `${key}:item:${index}`,
      );
    }

    invoiceSent = true;
    const invoiceBody = invoiceResponseSchema.safeParse(
      await calls.post(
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
      await calls.post(
        request.stripeAccountId,
        `/invoices/${invoiceBody.data.id}/finalize`,
        new URLSearchParams(),
        `${key}:finalize`,
      ),
    );
    if (!finalizeBody.success) return { status: "failed" };

    // Best-effort: staff can still share hosted_invoice_url if Stripe's own send fails.
    if (request.sendEmail !== false) {
      await calls
        .post(
          request.stripeAccountId,
          `/invoices/${finalizeBody.data.id}/send`,
          new URLSearchParams(),
          `${key}:send`,
        )
        .catch(() => undefined);
    }

    return { status: "created", ...toCreatedInvoice(finalizeBody.data, stripeCustomerId) };
  } catch (error) {
    if (stripeAnsweredStatus(error) === null) logStripeRequestThrew("create_invoice", error);
    // Once the invoice went out, only Stripe's own refusal says it billed
    // nobody; a 5xx, a 409 or a gateway's error may follow an invoice made.
    return invoiceSent && !stripeRefused(error) ? { status: "unanswered" } : { status: "failed" };
  }
}

async function refundStripeInvoice(
  calls: AccountCalls,
  stripeAccountId: string,
  stripeInvoiceId: string,
  idempotencyKey: string,
  amountCents?: number,
): Promise<RefundInvoiceResult> {
  // As `refundCheckoutSession`: no answer after the refund POST may be money moved.
  let refundSent = false;
  try {
    // No `expand[]=payment_intent`: Stripe rejects it with `parameter_unknown`; the id is enough.
    const invoiceBody = invoiceResponseSchema.safeParse(
      await calls.onAccount(stripeAccountId, {
        method: "GET",
        path: `/v1/invoices/${stripeInvoiceId}`,
      }),
    );
    if (!invoiceBody.success) return { status: "failed" };
    const paymentIntentId = paidPaymentIntentId(invoiceBody.data);
    if (!paymentIntentId) return { status: "not_refundable" };

    const form = new URLSearchParams({ payment_intent: paymentIntentId });
    // Only when asked: an absent `amount` is "all of it"; the full figure could hit a rounding refusal.
    if (amountCents !== undefined) {
      const currency = invoiceBody.data.currency;
      form.set("amount", String(currency ? toStripeAmount(amountCents, currency) : amountCents));
    }
    refundSent = true;
    const body = refundResponseSchema.safeParse(
      await calls.post(stripeAccountId, "/refunds", form, idempotencyKey),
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
}

async function retrieveStripeInvoice(
  calls: AccountCalls,
  stripeAccountId: string,
  stripeInvoiceId: string,
): Promise<InvoiceLookupResult> {
  try {
    const body = invoiceResponseSchema.safeParse(
      await calls.onAccount(stripeAccountId, {
        method: "GET",
        path: `/v1/invoices/${stripeInvoiceId}`,
      }),
    );
    if (!body.success || body.data.amount_paid === undefined) return { status: "failed" };
    return {
      status: "ok",
      invoice: {
        status: body.data.status,
        hostedInvoiceUrl: body.data.hosted_invoice_url ?? null,
        invoicePdfUrl: body.data.invoice_pdf ?? null,
        amountPaidCents: fromStripe(body.data.amount_paid, body.data.currency),
        totalCents: fromStripe(body.data.total, body.data.currency),
        taxCents: taxCentsOf(body.data),
      },
    };
  } catch (error) {
    if (stripeAnsweredStatus(error) === null) logStripeRequestThrew("retrieve_invoice", error);
    return { status: "failed" };
  }
}

function stripeInvoicingProvider(config: StripeKeySource, fetchImpl: Fetch): InvoicingProvider {
  const calls = accountCalls(config, fetchImpl);
  const { post } = calls;
  return {
    createInvoice: (request) => createStripeInvoice(calls, request),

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

    refundInvoice: (stripeAccountId, stripeInvoiceId, idempotencyKey, amountCents) =>
      refundStripeInvoice(calls, stripeAccountId, stripeInvoiceId, idempotencyKey, amountCents),

    retrieveInvoice: (stripeAccountId, stripeInvoiceId) =>
      retrieveStripeInvoice(calls, stripeAccountId, stripeInvoiceId),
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

/** The provider over a key source, or one answering `not_configured`; keys come from `stripe-providers.ts`. */
export function invoicingProviderFor(
  keys: StripeKeySource | null,
  fetchImpl: Fetch = fetch,
): InvoicingProvider {
  return keys ? stripeInvoicingProvider(keys, fetchImpl) : disabledInvoicingProvider;
}
