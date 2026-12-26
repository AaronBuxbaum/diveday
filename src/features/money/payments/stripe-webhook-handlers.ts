import { z } from "zod";
import type { DbExecutor } from "@/db/client";
import {
  markCheckoutExpiredBySessionId,
  markCheckoutPaymentFailedBySessionId,
} from "@/db/money/checkouts";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { disconnectShopStripeAccount } from "@/db/money/stripe-accounts";
import { hasNewerAccountUpdate } from "@/features/platform/webhook-events";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { stripeSessionIsSettled } from "@/lib/money/payments/checkout";
import type { PaymentSourceLookup } from "@/lib/money/payments/payment-sources";
import { fromStripeAmount } from "@/lib/money/payments/stripe-amounts";
import type { LogContext } from "@/lib/platform/log";
import { keysOf } from "@/lib/platform/typed-record";
import { applyPayoutEvent } from "./payout-event";
import {
  accountObjectSchema,
  applyAccountUpdate,
  applyDisputeEvent,
  chargeObjectSchema,
  handleInvoicePaid,
  handleInvoiceVoided,
  handleRefundUpdated,
  paidOutcome,
  recordSessionCustomer,
  recordSessionPaymentIntent,
  settleCheckoutPaid,
} from "./stripe-events";
import { checkoutSessionObjectSchema, idOf } from "./stripe-objects";
import type { StripeWebhookEvent } from "./webhook";

type StripeWebhookHandlerContext = {
  db: DbExecutor;
  event: StripeWebhookEvent;
  occurredAt: Date;
  expectedLivemode: boolean;
  sourceLookup: PaymentSourceLookup;
  logOutcome: (outcome: string, extra?: LogContext) => void;
};

type StripeWebhookHandled = "handled" | "deferred";

type StripeWebhookHandler = (context: StripeWebhookHandlerContext) => Promise<StripeWebhookHandled>;

async function sessionCompleted({
  db,
  event,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  const session = checkoutSessionObjectSchema.safeParse(event.data.object);
  if (!session.success) {
    logOutcome("malformed_payload");
    return "handled";
  }
  await recordSessionCustomer(db, session.data, event.account, logOutcome);
  await recordSessionPaymentIntent(db, session.data, event.account, logOutcome);
  if (!stripeSessionIsSettled(session.data)) {
    logOutcome("payment_not_settled");
    return "handled";
  }
  logOutcome(paidOutcome(await settleCheckoutPaid(db, session.data, event.account)));
  return "handled";
}

async function sessionAsyncSucceeded({
  db,
  event,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  const session = checkoutSessionObjectSchema.safeParse(event.data.object);
  if (!session.success) {
    logOutcome("malformed_payload");
    return "handled";
  }
  await recordSessionCustomer(db, session.data, event.account, logOutcome);
  await recordSessionPaymentIntent(db, session.data, event.account, logOutcome);
  logOutcome(paidOutcome(await settleCheckoutPaid(db, session.data, event.account)));
  return "handled";
}

function closedOutcome(
  checkout: { purpose: "fare" | "tip" } | null,
  fareOutcome: "checkout_payment_failed" | "checkout_expired",
): string {
  if (!checkout) return "session_not_found";
  return checkout.purpose === "tip" ? "tip_expired" : fareOutcome;
}

async function sessionAsyncFailed({
  db,
  event,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  const session = checkoutSessionObjectSchema.safeParse(event.data.object);
  if (!session.success) {
    logOutcome("malformed_payload");
    return "handled";
  }
  await recordSessionCustomer(db, session.data, event.account, logOutcome);
  const checkout = await markCheckoutPaymentFailedBySessionId(db, session.data.id, event.account);
  logOutcome(closedOutcome(checkout, "checkout_payment_failed"));
  return "handled";
}

async function sessionExpired({
  db,
  event,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  const session = checkoutSessionObjectSchema.safeParse(event.data.object);
  if (!session.success) {
    logOutcome("malformed_payload");
    return "handled";
  }
  await recordSessionCustomer(db, session.data, event.account, logOutcome);
  const checkout = await markCheckoutExpiredBySessionId(db, session.data.id, event.account);
  logOutcome(closedOutcome(checkout, "checkout_expired"));
  return "handled";
}

async function accountUpdated({
  db,
  event,
  occurredAt,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  const account = accountObjectSchema.safeParse(event.data.object);
  if (!account.success) {
    logOutcome("malformed_payload");
    return "handled";
  }
  if (await hasNewerAccountUpdate(db, account.data.id, event.id, occurredAt)) {
    logOutcome("stale_account_update", { account: account.data.id });
    return "handled";
  }
  const restricted = await applyAccountUpdate(db, account.data);
  logOutcome("account_updated", { account: account.data.id, restricted });
  return "handled";
}

async function accountDeauthorized({
  db,
  event,
  occurredAt,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  if (!event.account) {
    logOutcome("missing_account");
    return "handled";
  }
  const account = await disconnectShopStripeAccount(db, event.account, {
    deauthorizedAt: occurredAt,
  });
  logOutcome(
    account && account.disconnectedAt === null
      ? "stale_account_deauthorization"
      : "account_disconnected",
  );
  return "handled";
}

async function chargeRefunded({
  db,
  event,
  occurredAt,
  sourceLookup,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  const charge = chargeObjectSchema.safeParse(event.data.object);
  if (!charge.success) {
    logOutcome("malformed_payload");
    return "handled";
  }
  if (!event.account) {
    logOutcome("missing_account");
    return "handled";
  }
  const paymentIntentId = idOf(charge.data.payment_intent);
  if (!paymentIntentId) {
    logOutcome("refund_target_not_found");
    return "handled";
  }
  const outcome = await recordStripeChargeRefund(
    db,
    {
      stripeAccountId: event.account,
      paymentIntentId,
      amountRefundedCents: charge.data.currency
        ? fromStripeAmount(charge.data.amount_refunded, charge.data.currency)
        : charge.data.amount_refunded,
      chargeId: charge.data.id,
      occurredAt,
    },
    sourceLookup,
  );
  if (outcome.status === "deferred") return "deferred";
  logOutcome(
    outcome.status === "not_found" ? "refund_target_not_found" : `refund_${outcome.status}`,
  );
  if (outcome.status === "order_refunded") dispatchIntegrationsAfterResponse();
  return "handled";
}

async function disputeChanged({
  db,
  event,
  occurredAt,
  sourceLookup,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  logOutcome(await applyDisputeEvent(db, event, occurredAt, sourceLookup));
  return "handled";
}

async function payoutChanged({
  db,
  event,
  occurredAt,
  expectedLivemode,
  logOutcome,
}: StripeWebhookHandlerContext): Promise<StripeWebhookHandled> {
  logOutcome(await applyPayoutEvent(db, event, occurredAt, expectedLivemode));
  return "handled";
}

export const stripeWebhookHandlers = {
  "invoice.paid": async ({ db, event, logOutcome }) => {
    const { outcome, extra } = await handleInvoicePaid(db, event);
    if (outcome === "deferred") return "deferred";
    logOutcome(outcome, extra);
    return "handled";
  },
  "invoice.voided": async ({ db, event, logOutcome }) => {
    logOutcome(await handleInvoiceVoided(db, event));
    return "handled";
  },
  "checkout.session.completed": sessionCompleted,
  "checkout.session.async_payment_succeeded": sessionAsyncSucceeded,
  "checkout.session.async_payment_failed": sessionAsyncFailed,
  "checkout.session.expired": sessionExpired,
  "account.updated": accountUpdated,
  "account.application.deauthorized": accountDeauthorized,
  "charge.refunded": chargeRefunded,
  "charge.refund.updated": async ({ db, event, occurredAt, sourceLookup, logOutcome }) => {
    const outcome = await handleRefundUpdated(db, event, occurredAt, sourceLookup);
    if (outcome === "refund_failure_deferred") return "deferred";
    logOutcome(outcome);
    return "handled";
  },
  "charge.dispute.created": disputeChanged,
  "charge.dispute.updated": disputeChanged,
  "charge.dispute.closed": disputeChanged,
  "payout.paid": payoutChanged,
  "payout.failed": payoutChanged,
  "payout.canceled": payoutChanged,
} satisfies Record<string, StripeWebhookHandler>;

export type HandledStripeEventType = keyof typeof stripeWebhookHandlers;

const PAYMENT_SOURCE_EVENTS = new Set<string>([
  "charge.refunded",
  "charge.refund.updated",
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
] satisfies HandledStripeEventType[]);

const paymentIntentHolderSchema = z.object({
  payment_intent: z.union([z.string().min(1), z.object({ id: z.string().min(1) })]).nullish(),
});

export function paymentIntentToResolve(
  event: StripeWebhookEvent,
): { stripeAccountId: string; paymentIntentId: string } | null {
  if (!event.account || !PAYMENT_SOURCE_EVENTS.has(event.type)) return null;
  const holder = paymentIntentHolderSchema.safeParse(event.data.object);
  const paymentIntentId = holder.success ? idOf(holder.data.payment_intent) : null;
  return paymentIntentId ? { stripeAccountId: event.account, paymentIntentId } : null;
}

export function stripeWebhookHandlerFor(type: string): StripeWebhookHandler | null {
  const known = keysOf(stripeWebhookHandlers).find((candidate) => candidate === type);
  return known ? stripeWebhookHandlers[known] : null;
}
