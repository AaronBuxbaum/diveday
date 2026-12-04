import type { AppDb } from "@/db/client";
import { getDb } from "@/db/client";
import {
  BILLING_LEDGER_PREFIX,
  billingConfigFromEnvironment,
  billingKeyIsLive,
  readBillingEvent,
} from "@/features/money/billing";
import { verifyStripeWebhook } from "@/features/money/payments";
import { applyBillingEffect } from "@/features/money/shop-subscriptions";
import { sentry } from "@/features/platform/sentry-server";
import {
  claimStripeWebhookEvent,
  releaseStripeWebhookEventClaim,
} from "@/features/platform/webhook-events";
import { logWebhookRefusal } from "@/features/platform/webhook-refusal";
import { type LogContext, log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

/**
 * DiveDay's own subscription webhook: what a shop pays DiveDay, on DiveDay's
 * own Stripe account, kept apart from the Connect endpoint at
 * `/api/webhooks/stripe` in its route, its secret, and its key.
 *
 * The same five steps as that endpoint, in the same order and for the same
 * reasons:
 *
 * 1. Not configured → 503, so Stripe retries once somebody configures it
 *    rather than marking deliveries done that were never read.
 * 2. Signature and timestamp checked against `BILLING_STRIPE_WEBHOOK_SECRET`
 *    before the body is trusted; any failure is a 400.
 * 3. An event whose `livemode` disagrees with the configured key is
 *    acknowledged and ignored — a correctly signed test event must never
 *    move a live subscription.
 * 4. The event id is claimed in the ledger before anything is handled, so a
 *    replay is a no-op; a handler that throws gives the claim back and answers
 *    500, so Stripe's retry really retries.
 * 5. Every outcome, including every refusal, is one log line.
 */
export async function POST(request: Request) {
  const config = billingConfigFromEnvironment();
  if (!config) {
    logWebhookRefusal("billing", "not_configured");
    return new Response(null, { status: 503 });
  }

  const payload = await request.text();
  const verification = verifyStripeWebhook(
    payload,
    request.headers.get("stripe-signature"),
    config.webhookSecret,
  );
  if (verification.status !== "verified") {
    logWebhookRefusal("billing", verification.status);
    return new Response(null, { status: verification.status === "not_configured" ? 503 : 400 });
  }

  const { event } = verification;
  log("billing_webhook.event_received", "info", { eventId: event.id, eventType: event.type });
  const logOutcome = (outcome: string, extra: LogContext = {}) =>
    log("billing_webhook.handler_outcome", "info", {
      eventId: event.id,
      eventType: event.type,
      outcome,
      ...extra,
    });

  if (event.livemode !== billingKeyIsLive(config)) {
    logOutcome("livemode_mismatch", { livemode: event.livemode ?? null });
    return new Response(null, { status: 200 });
  }

  const db = await getDb();
  const receivedAt = nowDate();
  const ledgerId = `${BILLING_LEDGER_PREFIX}${event.id}`;
  const claimed = await claimStripeWebhookEvent(db, {
    id: ledgerId,
    type: event.type,
    account: null,
    occurredAt: event.created !== undefined ? new Date(event.created * 1000) : receivedAt,
  });
  if (!claimed) {
    logOutcome("duplicate_event");
    return new Response(null, { status: 200 });
  }

  let outcome: string;
  try {
    outcome = await handle(db, event, receivedAt, logOutcome);
  } catch (error) {
    const released = await releaseClaim(db, ledgerId, event);
    await reportBillingFailure(error, event, "handler");
    logOutcome("handler_failed", { claimReleased: released });
    return new Response(null, { status: 500 });
  }
  if (outcome === "subscription_not_linked") {
    // A paid invoice that beat its own subscription's events here. Not an
    // error: give the claim back and ask Stripe to deliver it again later,
    // by which time the subscription is linked and the invoice can count.
    const released = await releaseClaim(db, ledgerId, event);
    logOutcome("retry_later", { claimReleased: released });
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 200 });
}

/**
 * Give the claim back so Stripe's retry is handled, not read as a duplicate. A
 * release that throws is reported and answered as not released: it must never
 * replace the response Stripe is waiting on, and it is the one case a retry
 * cannot heal.
 */
async function releaseClaim(
  db: AppDb,
  ledgerId: string,
  event: { id: string; type: string },
): Promise<boolean> {
  try {
    return await releaseStripeWebhookEventClaim(db, ledgerId);
  } catch (releaseError) {
    await reportBillingFailure(releaseError, event, "claim_release");
    return false;
  }
}

async function handle(
  db: AppDb,
  event: Parameters<typeof readBillingEvent>[0],
  receivedAt: Date,
  logOutcome: (outcome: string, extra?: LogContext) => void,
): Promise<string> {
  const effect = readBillingEvent(event, receivedAt);
  if (effect.kind === "ignored") {
    logOutcome(effect.reason);
    return effect.reason;
  }
  const outcome = await applyBillingEffect(db, effect);
  const customer = effect.kind === "malformed" ? null : effect.customerId;
  if (outcome === "first_paid") {
    // The "first paid month" milestone, as an event a log reader can count.
    // The durable records are `shop_subscriptions.first_paid_at` and the
    // `first_paid_month` row in `shop_milestones`.
    log("billing.first_paid_month", "info", { eventId: event.id, customer });
  }
  // A refusal that a person should look at is a warning, not routine.
  const needsAPerson =
    outcome === "tenant_mismatch" ||
    outcome === "foreign_subscription" ||
    outcome === "subscription_claimed_elsewhere" ||
    outcome === "customer_not_found";
  if (needsAPerson) {
    log("billing_webhook.refused", "warn", {
      eventId: event.id,
      eventType: event.type,
      outcome,
      customer,
    });
  }
  logOutcome(outcome, { customer });
  return outcome;
}

/** A billing webhook failure, reported to Sentry with its real message and stack. */
async function reportBillingFailure(
  error: unknown,
  event: { id: string; type: string },
  stage: "handler" | "claim_release",
) {
  await sentry.captureException(error, {
    tags: {
      stripe_event_id: event.id,
      billing_webhook_event_type: event.type,
      billing_webhook_stage: stage,
    },
  });
}
