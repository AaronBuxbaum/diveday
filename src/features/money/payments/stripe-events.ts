/**
 * The Stripe webhook's per-event handlers. The route (`src/app/api/webhooks/stripe/route.ts`)
 * verifies, claims and dispatches; each handler here applies one event's object.
 */
import { z } from "zod";
import type { DbExecutor } from "@/db/client";
import {
  markCheckoutPaidBySessionId,
  recordCheckoutPaymentIntent,
  recordCheckoutStripeCustomer,
} from "@/db/money/checkouts";
import {
  applyInvoicePaid,
  markOrderVoidedByInvoiceId,
  recordOrderPaymentIntent,
} from "@/db/money/orders";
import { applyStripeAccountStatus } from "@/db/money/stripe-accounts";
import { sendPartyPaymentReceipt } from "@/features/money/party-payment-receipt";
import { recordStripeDispute } from "@/features/money/payment-disputes";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import { tellOwnersPaymentsRestricted } from "@/features/money/stripe-restricted";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { invoicePaymentIntentId } from "@/lib/money/payments/invoicing";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { fromStripeAmount, fromStripeAmountOrNull } from "@/lib/money/payments/stripe-amounts";
import type { LogContext } from "@/lib/platform/log";
import { refundFailureReasonOf } from "./refund-failure-reason";
import {
  type checkoutSessionObjectSchema,
  idOf,
  inShopUnits,
  invoiceObjectSchema,
} from "./stripe-objects";
import type { StripeWebhookEvent } from "./webhook";

/** Only the cumulative `amount_refunded` is read: it makes every delivery order converge. */
export const chargeObjectSchema = z.object({
  id: z.string().min(1),
  amount_refunded: z.number().int().nonnegative(),
  currency: z.string().min(3).max(3).nullable().optional(),
  payment_intent: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
});

/**
 * The Refund a `charge.refund.updated` event carries. Only a refund whose
 * status became `failed` or `canceled` changes anything here.
 */
const refundObjectSchema = z.object({
  id: z.string().min(1),
  amount: z.number().int().nonnegative(),
  currency: z.string().min(1),
  status: z.string().nullable().optional(),
  // Narrowed to Stripe's documented codes: the row is kept through an erasure
  // on the promise that it holds no free text.
  failure_reason: z.unknown().optional().transform(refundFailureReasonOf),
  payment_intent: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
});

/**
 * `"deferred"` while a counter claim on the invoice is in flight. A counter settlement logs its order
 * id, the only join to who tapped when the counter call died after Stripe answered.
 */
export async function handleInvoicePaid(
  db: DbExecutor,
  event: StripeWebhookEvent,
): Promise<{ outcome: string; extra?: LogContext }> {
  const invoice = invoiceObjectSchema.safeParse(event.data.object);
  if (!invoice.success) return { outcome: "malformed_payload" };
  const outcome = await applyInvoicePaid(db, {
    stripeInvoiceId: invoice.data.id,
    amountPaidCents:
      fromStripeAmountOrNull(invoice.data.amount_paid ?? 0, invoice.data.currency) ?? 0, // mutation-ok: both fallbacks are 0, so ?? and || agree
    expectedAccountId: event.account,
    taxCents: invoiceTaxCents(invoice.data),
    paidOutOfBand: invoice.data.paid_out_of_band,
  });
  if (outcome.status === "deferred") return { outcome: "deferred" };
  if (outcome.status === "not_found") return { outcome: "order_not_found" };
  // A counter order's money never passed through a PaymentIntent, whatever the invoice holds.
  const paymentIntentId =
    outcome.status === "settled" ? invoicePaymentIntentId(event.data.object) : null;
  if (paymentIntentId) {
    await recordOrderPaymentIntent(db, {
      stripeInvoiceId: invoice.data.id,
      paymentIntentId,
      expectedAccountId: event.account,
    });
  }
  // After the 200: Stripe retries on a slow response (ADR 20260919-integration-delivery-is-write-driven).
  dispatchIntegrationsAfterResponse();
  return outcome.status === "settled"
    ? { outcome: "order_paid" }
    : {
        outcome: "order_paid_at_counter",
        extra: { orderId: outcome.order.id, shopId: outcome.order.shopId },
      };
}

export async function handleInvoiceVoided(
  db: DbExecutor,
  event: StripeWebhookEvent,
): Promise<string> {
  const invoice = invoiceObjectSchema.safeParse(event.data.object);
  if (!invoice.success) return "malformed_payload";
  // An invoice id with no account to cross-check could name any shop's order.
  if (!event.account) return "missing_account";
  const order = await markOrderVoidedByInvoiceId(db, invoice.data.id, event.account);
  if (!order) return "order_not_found";
  dispatchIntegrationsAfterResponse();
  return "order_voided";
}

/** A refund that fails later puts the money back in the shop's balance, so the diver shows as owed. */
export async function handleRefundUpdated(
  db: DbExecutor,
  event: StripeWebhookEvent,
  occurredAt: Date,
  sourceLookup: PaymentSourceLookup,
): Promise<string> {
  const refund = refundObjectSchema.safeParse(event.data.object);
  if (!refund.success) return "malformed_payload";
  if (!event.account) return "missing_account";
  const paymentIntentId = idOf(refund.data.payment_intent);
  if (!paymentIntentId) return "refund_target_not_found";
  const outcome = await recordStripeRefundFailure(
    db,
    {
      stripeAccountId: event.account,
      paymentIntentId,
      refund: {
        id: refund.data.id,
        amountCents: fromStripeAmount(refund.data.amount, refund.data.currency),
        currency: refund.data.currency,
        status: refund.data.status ?? "", // mutation-ok: on "" and on a missing status ?? and || both give ""
        failureReason: refund.data.failure_reason ?? null, // mutation-ok: the transform yields a code or null, never another falsy value
      },
      occurredAt,
    },
    sourceLookup,
  );
  return `refund_failure_${outcome.status}`;
}

/** The Dispute every `charge.dispute.*` event carries. */
const disputeObjectSchema = z.object({
  id: z.string().min(1),
  amount: z.number().int().nonnegative(),
  currency: z.string().min(1),
  created: z.number().int(),
  status: z.string().min(1),
  reason: z.string().nullable().optional(),
  payment_intent: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
  evidence_details: z
    .object({ due_by: z.number().int().nullable().optional() })
    .nullable()
    .optional(),
});

/** Best-effort: it must never swallow a settlement, and a refund that finds no intent asks Stripe. */
export async function recordSessionPaymentIntent(
  db: DbExecutor,
  session: z.infer<typeof checkoutSessionObjectSchema>,
  expectedAccountId: string | undefined,
  logOutcome: (outcome: string, extra?: LogContext) => void,
): Promise<void> {
  const paymentIntentId = idOf(session.payment_intent);
  if (!paymentIntentId) return;
  try {
    await recordCheckoutPaymentIntent(db, {
      stripeSessionId: session.id,
      paymentIntentId,
      expectedAccountId,
    });
  } catch (error) {
    logOutcome("payment_intent_record_failed", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}

/**
 * Run on every `checkout.session.*` branch: a failed session still leaves a Customer that diver
 * erasure must name. Best-effort, so it never swallows a settlement.
 */
export async function recordSessionCustomer(
  db: DbExecutor,
  session: z.infer<typeof checkoutSessionObjectSchema>,
  expectedAccountId: string | undefined,
  logOutcome: (outcome: string, extra?: LogContext) => void,
): Promise<void> {
  const customer = session.customer;
  if (!customer) return;
  const stripeCustomerId = typeof customer === "string" ? customer : customer.id;
  try {
    await recordCheckoutStripeCustomer(db, {
      stripeSessionId: session.id,
      stripeCustomerId,
      expectedAccountId,
    });
  } catch (error) {
    logOutcome("customer_record_failed", {
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}

/**
 * A `charge.dispute.*` event, scoped to the event's own `account` (ADR
 * 20261009-stripe-reversals-reach-diveday). Returns the outcome to log.
 */
export async function applyDisputeEvent(
  db: DbExecutor,
  event: StripeWebhookEvent,
  occurredAt: Date,
  sourceLookup: PaymentSourceLookup,
): Promise<string> {
  const dispute = disputeObjectSchema.safeParse(event.data.object);
  if (!dispute.success) return "malformed_payload";
  if (!event.account) return "missing_account";
  const paymentIntentId = idOf(dispute.data.payment_intent);
  if (!paymentIntentId) return "dispute_target_not_found";
  const dueBy = dispute.data.evidence_details?.due_by;
  const outcome = await recordStripeDispute(
    db,
    {
      stripeAccountId: event.account,
      eventType: event.type,
      occurredAt,
      dispute: {
        id: dispute.data.id,
        paymentIntentId,
        amountCents: fromStripeAmount(dispute.data.amount, dispute.data.currency),
        currency: dispute.data.currency,
        reason: dispute.data.reason ?? null,
        status: dispute.data.status,
        evidenceDueBy: dueBy ? new Date(dueBy * 1000) : null,
        createdAt: new Date(dispute.data.created * 1000),
      },
    },
    sourceLookup,
  );
  if (outcome.status === "recorded") return "dispute_recorded";
  return outcome.status === "stale" ? "stale_dispute_event" : "dispute_target_not_found";
}

function invoiceTaxCents(invoice: z.infer<typeof invoiceObjectSchema>): number | null {
  const amounts = invoice.total_tax_amounts ?? invoice.total_taxes; // mutation-ok: a tax list is an array, never falsy
  return amounts
    ? fromStripeAmountOrNull(
        amounts.reduce((total, entry) => total + entry.amount, 0),
        invoice.currency,
      )
    : null;
}

export const accountObjectSchema = z.object({
  id: z.string().min(1),
  charges_enabled: z.boolean(),
  payouts_enabled: z.boolean(),
  details_submitted: z.boolean(),
  // Optional: `applyStripeAccountStatus` leaves the stored currency untouched when it is missing.
  default_currency: z.string().optional(),
});

/** Tells the owners once per change of state when card payments turn off; the telling never throws. */
export async function applyAccountUpdate(
  db: DbExecutor,
  account: {
    id: string;
    charges_enabled: boolean;
    payouts_enabled: boolean;
    details_submitted: boolean;
    default_currency?: string;
  },
): Promise<boolean> {
  const applied = await applyStripeAccountStatus(db, account.id, {
    chargesEnabled: account.charges_enabled,
    payoutsEnabled: account.payouts_enabled,
    detailsSubmitted: account.details_submitted,
    defaultCurrency: account.default_currency,
  });
  if (applied.newlyRestricted && applied.account?.paymentsRestrictedAt) {
    await tellOwnersPaymentsRestricted(db, {
      shopId: applied.account.shopId,
      restrictedAt: applied.account.paymentsRestrictedAt,
    });
  }
  return applied.newlyRestricted;
}

export function paidOutcome(checkout: { purpose: "fare" | "tip" } | null): string {
  if (!checkout) return "session_not_found";
  return checkout.purpose === "tip" ? "tip_paid" : "checkout_paid";
}

export async function settleCheckoutPaid(
  db: DbExecutor,
  session: z.infer<typeof checkoutSessionObjectSchema>,
  account: string | undefined,
) {
  const settlement = { firstCompletion: false, reportedOverCeiling: false };
  const checkout = await markCheckoutPaidBySessionId(db, {
    stripeSessionId: session.id,
    expectedAccountId: account,
    settledTotalCents: inShopUnits(session.amount_total, session.currency),
    settledTaxCents: inShopUnits(session.total_details?.amount_tax, session.currency),
    outcome: settlement,
  });
  // A tip never reports as a first completion; the purpose is checked here as well.
  if (checkout && checkout.purpose === "fare" && settlement.firstCompletion) {
    await sendPartyPaymentReceipt(db, checkout, {
      currency: session.currency ?? null, // mutation-ok: the schema refuses a currency under three letters, so ?? and || agree
      overCeiling: settlement.reportedOverCeiling,
    });
  }
  return checkout;
}
