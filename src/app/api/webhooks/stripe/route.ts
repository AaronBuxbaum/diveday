import { getDb } from "@/db/client";
import { stripeAccountHolder } from "@/db/money/stripe-accounts";
import { paymentSourceAhead } from "@/db/money/stripe-payment-targets";
import { paymentSourceLookupFromEnvironment } from "@/db/money/stripe-providers";
import {
  accountObjectSchema,
  paymentIntentToResolve,
  STRIPE_MAX_BODY_BYTES,
  stripeWebhookHandlerFor,
  verifyStripeWebhook,
} from "@/features/money/payments";
import { sentry } from "@/features/platform/sentry-server";
import {
  claimStripeWebhookEvent,
  releaseStripeWebhookEventClaim,
} from "@/features/platform/webhook-events";
import { WebhookRefusal, webhookRoute } from "@/features/platform/webhook-route";
import { demoStripeAccount, platformKeyIsLive } from "@/lib/money/payments/stripe-keys";
import { liveEnvironment, readEnv } from "@/lib/platform/env";
import { errorCauseTokens, errorClassToken } from "@/lib/platform/error-token";
import { type LogContext, log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

export const POST = webhookRoute({
  webhook: "stripe",
  maxBytes: STRIPE_MAX_BODY_BYTES,
  verify: ({ payload, headers }) => {
    const signature = headers.get("stripe-signature");
    let verification = verifyStripeWebhook(payload, signature, readEnv("STRIPE_WEBHOOK_SECRET"));
    // Which secret actually verified the signature — used below to refuse a
    // livemode mismatch (security review finding, specialist-optimization-audit
    // §5): a correctly-signed *test-mode* event must never reach the handlers
    // that flip live orders/checkouts/tips to paid.
    let verifiedWith: "live" | "test" = "live";

    if (
      (verification.status === "not_configured" || verification.status === "invalid_signature") &&
      readEnv("STRIPE_TEST_WEBHOOK_SECRET")
    ) {
      const testVerification = verifyStripeWebhook(
        payload,
        signature,
        readEnv("STRIPE_TEST_WEBHOOK_SECRET"),
      );
      if (testVerification.status === "verified" || verification.status === "not_configured") {
        verification = testVerification;
        verifiedWith = "test";
      }
    }
    return verification.status === "verified"
      ? { event: verification.event, verifiedWith }
      : new WebhookRefusal(verification.status);
  },
  run: async ({ event, verifiedWith }) => {
    const db = await getDb();

    // Stripe's own event-creation time when present (real events always send
    // one); our own clock for a hand-built fixture that omits it. Recorded on
    // the ledger row and used to order same-account `account.updated` events —
    // see `hasNewerAccountUpdate`.
    const occurredAt = event.created !== undefined ? new Date(event.created * 1000) : nowDate();
    const accountId = event.account ?? null;

    /**
     * What goes in the ledger row's `account` column.
     *
     * For an ordinary Connect delivery this is just `event.account`. The
     * exception is `account.updated`, whose ordering defense reads that column
     * back keyed on the connected account id **taken from the event body**
     * (`hasNewerAccountUpdate(db, account.data.id, …)`). If Stripe ever delivers
     * one without a top-level `account`, writer and reader would disagree: every
     * such row would store `null`, the staleness query would match nothing, and
     * the check would silently degrade to the last-write-wins on
     * `charges_enabled` a previous security pass closed. So the writer falls back
     * to the same id the reader will use (security review finding).
     */
    const claimAccountId =
      accountId ??
      (event.type === "account.updated"
        ? (accountObjectSchema.safeParse(event.data.object).data?.id ?? null)
        : null);

    // The only observability this endpoint has: one line per delivery naming the
    // event id/type/connected account, and one more per outcome below —
    // including a `null`/refused handler result, which is otherwise a silent
    // 200 with no trace anywhere (docs product/archive/
    // specialist-optimization-audit-20260731.md §7).
    log("stripe_webhook.event_received", "info", {
      eventId: event.id,
      eventType: event.type,
      account: accountId,
    });
    const logOutcome = (outcome: string, extra: LogContext = {}) =>
      log("stripe_webhook.handler_outcome", "info", {
        eventId: event.id,
        eventType: event.type,
        account: accountId,
        outcome,
        ...extra,
      });

    // A live-secret-verified event must carry livemode:true and a
    // test-secret-verified event must carry livemode:false — Stripe's own
    // events always satisfy this by construction. Anything else (including a
    // real event's mode not matching the secret that verified it, or the field
    // being absent) is refused with a 200-and-ignore rather than a non-2xx,
    // since a non-2xx makes Stripe retry the same mismatched event forever.
    const expectedLivemode = verifiedWith === "live";
    if (event.livemode !== expectedLivemode) {
      logOutcome("livemode_mismatch", { verifiedWith, livemode: event.livemode ?? null });
      return new Response(null, { status: 200 });
    }
    // On a deployment that takes real money, the only test-mode traffic with
    // any business here is the canonical demo's: its checkout runs on the
    // test-mode key (ADR 20261009-demo-test-mode-payments). A test event about
    // any other account, about none, or about the demo's account while anyone
    // but the canonical demo holds it, changes nothing, so a test-mode secret
    // configured for the demo cannot move a real shop's order. "Takes real
    // money" is any sign of it, not the key's prefix alone: a live webhook
    // secret configured, a live platform key, or Vercel's production
    // environment. A deployment that is test mode throughout is unaffected.
    if (verifiedWith === "test" && takesRealMoney()) {
      const demoAccountId = demoStripeAccount()?.accountId;
      const holder =
        demoAccountId && claimAccountId === demoAccountId
          ? await stripeAccountHolder(db, demoAccountId)
          : null;
      if (!holder?.isCanonicalDemo) {
        logOutcome("test_event_outside_demo", { verifiedWith });
        return new Response(null, { status: 200 });
      }
    }

    const handler = stripeWebhookHandlerFor(event.type);
    if (!handler) {
      logOutcome("unhandled_event_type");
      return new Response(null, { status: 200 });
    }

    const sourceLookup = await paymentSourceAhead(
      db,
      paymentIntentToResolve(event),
      paymentSourceLookupFromEnvironment(liveEnvironment(), fetch, { livemode: expectedLivemode }),
    );
    let handlerError: { error: unknown } | null = null;
    const delivery = await db
      .transaction(async (tx): Promise<Delivery> => {
        const claimed = await claimStripeWebhookEvent(tx, {
          id: event.id,
          type: event.type,
          account: claimAccountId,
          occurredAt,
        });
        if (!claimed) return { kind: "duplicate" };
        try {
          const handled = await tx.transaction((handlerTx) =>
            handler({
              db: handlerTx,
              event,
              occurredAt,
              expectedLivemode,
              sourceLookup,
              logOutcome,
            }),
          );
          if (handled === "handled") return { kind: "handled" };
          await releaseStripeWebhookEventClaim(tx, event.id);
          return { kind: "deferred" };
        } catch (error) {
          handlerError = { error };
          await releaseStripeWebhookEventClaim(tx, event.id);
          return { kind: "failed", error };
        }
      })
      .catch(async (error: unknown): Promise<Delivery> => {
        if (!handlerError) return { kind: "failed", error };
        await reportClaimReleaseFailure(error, event, accountId);
        return { kind: "failed", error: handlerError.error };
      });

    if (delivery.kind === "duplicate") {
      logOutcome("duplicate_event");
      return new Response(null, { status: 200 });
    }
    if (delivery.kind === "deferred") {
      logOutcome("deferred", { claimReleased: true });
      return new Response(null, { status: 503 });
    }
    if (delivery.kind === "failed") {
      await reportToSentry(delivery.error, event, "handler");
      logOutcome("handler_failed", {
        claimReleased: true,
        errorCode: errorClassToken(delivery.error),
        ...errorCauseTokens(delivery.error),
      });
      return new Response(null, { status: 500 });
    }
    return new Response(null, { status: 200 });
  },
});

type Delivery = { kind: "duplicate" | "handled" | "deferred" } | { kind: "failed"; error: unknown };

async function reportClaimReleaseFailure(
  releaseError: unknown,
  event: { id: string; type: string },
  accountId: string | null,
): Promise<void> {
  await reportToSentry(releaseError, event, "claim_release");
  log("stripe_webhook.claim_release_failed", "error", {
    eventId: event.id,
    eventType: event.type,
    account: accountId,
    errorCode: errorClassToken(releaseError),
    ...errorCauseTokens(releaseError),
  });
}

/** A webhook failure, reported to Sentry with its real message and stack. */
async function reportToSentry(
  error: unknown,
  event: { id: string; type: string },
  stage: "handler" | "claim_release",
) {
  await sentry.captureException(error, {
    tags: {
      stripe_event_id: event.id,
      stripe_webhook_event_type: event.type,
      stripe_webhook_stage: stage,
    },
  });
}

/** Whether this deployment moves real money: any one sign is enough. */
function takesRealMoney(): boolean {
  return (
    Boolean(readEnv("STRIPE_WEBHOOK_SECRET")?.trim()) ||
    platformKeyIsLive() ||
    readEnv("VERCEL_ENV") === "production"
  );
}
