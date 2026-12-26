import type { DbExecutor } from "@/db/client";
import { getDb } from "@/db/client";
import {
  BILLING_LEDGER_PREFIX,
  billingConfigFromEnvironment,
  billingKeyIsLive,
  readBillingEvent,
} from "@/features/money/billing";
import { STRIPE_MAX_BODY_BYTES, verifyStripeWebhook } from "@/features/money/payments";
import { applyBillingEffect } from "@/features/money/shop-subscriptions";
import { sentry } from "@/features/platform/sentry-server";
import { handleStripeEventOnce } from "@/features/platform/stripe-event-once";
import { WebhookRefusal, webhookRoute } from "@/features/platform/webhook-route";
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
 * 4. The event id is claimed in the ledger in the transaction that handles it,
 *    so a replay is a no-op and a failed or stopped delivery answers 500 and
 *    keeps no claim, so Stripe's retry really retries.
 * 5. Every outcome, including every refusal, is one log line.
 */
export const POST = webhookRoute({
  webhook: "billing",
  maxBytes: STRIPE_MAX_BODY_BYTES,
  verify: ({ payload, headers }) => {
    const config = billingConfigFromEnvironment();
    if (!config) return new WebhookRefusal("not_configured");
    const verification = verifyStripeWebhook(
      payload,
      headers.get("stripe-signature"),
      config.webhookSecret,
    );
    return verification.status === "verified"
      ? { event: verification.event, config }
      : new WebhookRefusal(verification.status);
  },
  run: async ({ event, config }) => {
    log("billing_webhook.event_received", "info", { eventId: event.id, eventType: event.type });
    const logOutcome = (outcomeName: string, extra: LogContext = {}) =>
      log("billing_webhook.handler_outcome", "info", {
        eventId: event.id,
        eventType: event.type,
        outcome: outcomeName,
        ...extra,
      });

    if (event.livemode !== billingKeyIsLive(config)) {
      logOutcome("livemode_mismatch", { livemode: event.livemode ?? null });
      return new Response(null, { status: 200 });
    }

    const db = await getDb();
    const receivedAt = nowDate();
    const ledgerId = `${BILLING_LEDGER_PREFIX}${event.id}`;
    const delivery = await handleStripeEventOnce(
      db,
      {
        id: ledgerId,
        type: event.type,
        account: null,
        occurredAt: event.created !== undefined ? new Date(event.created * 1000) : receivedAt,
      },
      // A paid invoice that beat its own subscription's events here is not an
      // error: Stripe delivers it again once the subscription is linked.
      async (tx) =>
        (await handle(tx, event, receivedAt, logOutcome)) === "subscription_not_linked"
          ? "deferred"
          : "handled",
      (error) => reportBillingFailure(error, event, "claim_release"),
    );
    if (delivery.kind === "duplicate") {
      logOutcome("duplicate_event");
      return new Response(null, { status: 200 });
    }
    if (delivery.kind === "failed") {
      await reportBillingFailure(delivery.error, event, "handler");
      logOutcome("handler_failed");
      return new Response(null, { status: 500 });
    }
    if (delivery.kind === "deferred") {
      logOutcome("retry_later");
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 200 });
  },
});

async function handle(
  db: DbExecutor,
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
