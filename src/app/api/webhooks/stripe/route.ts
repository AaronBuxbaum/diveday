import type { AppDb } from "@/db/client";
import { getDb } from "@/db/client";
import {
  markCheckoutExpiredBySessionId,
  markCheckoutPaymentFailedBySessionId,
} from "@/db/money/checkouts";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { disconnectShopStripeAccount, stripeAccountHolder } from "@/db/money/stripe-accounts";
import { paymentSourceLookupFromEnvironment } from "@/db/money/stripe-providers";
import {
  accountObjectSchema,
  applyAccountUpdate,
  applyDisputeEvent,
  applyPayoutEvent,
  chargeObjectSchema,
  checkoutSessionObjectSchema,
  handleInvoicePaid,
  handleInvoiceVoided,
  handleRefundUpdated,
  idOf,
  paidOutcome,
  recordSessionCustomer,
  recordSessionPaymentIntent,
  settleCheckoutPaid,
  verifyStripeWebhook,
} from "@/features/money/payments";
import { sentry } from "@/features/platform/sentry-server";
import {
  claimStripeWebhookEvent,
  hasNewerAccountUpdate,
  releaseStripeWebhookEventClaim,
} from "@/features/platform/webhook-events";
import { logWebhookRefusal } from "@/features/platform/webhook-refusal";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { stripeSessionIsSettled } from "@/lib/money/payments/checkout";
import { fromStripeAmountOrNull } from "@/lib/money/payments/stripe-amounts";
import { demoStripeAccount, platformKeyIsLive } from "@/lib/money/payments/stripe-keys";
import { errorCauseTokens, errorClassToken } from "@/lib/platform/error-token";
import { type LogContext, log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";

export async function POST(request: Request) {
  const payload = await request.text();
  const signature = request.headers.get("stripe-signature");
  let verification = verifyStripeWebhook(payload, signature, process.env.STRIPE_WEBHOOK_SECRET);
  // Which secret actually verified the signature — used below to refuse a
  // livemode mismatch (security review finding, specialist-optimization-audit
  // §5): a correctly-signed *test-mode* event must never reach the handlers
  // that flip live orders/checkouts/tips to paid.
  let verifiedWith: "live" | "test" = "live";

  if (
    (verification.status === "not_configured" || verification.status === "invalid_signature") &&
    process.env.STRIPE_TEST_WEBHOOK_SECRET
  ) {
    const testVerification = verifyStripeWebhook(
      payload,
      signature,
      process.env.STRIPE_TEST_WEBHOOK_SECRET,
    );
    if (testVerification.status === "verified" || verification.status === "not_configured") {
      verification = testVerification;
      verifiedWith = "test";
    }
  }

  if (verification.status !== "verified") {
    logWebhookRefusal("stripe", verification.status);
    return new Response(null, { status: verification.status === "not_configured" ? 503 : 400 });
  }

  const { event } = verification;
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
  // Which charge a reversal is about, asked of Stripe with the event account's
  // own key, of the event's mode (ADR 20261009-stripe-reversals-reach-diveday).
  const sourceLookup = paymentSourceLookupFromEnvironment(process.env, fetch, {
    livemode: expectedLivemode,
    db: async () => db,
  });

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

  // Claim this event id before doing anything else: a redelivered event
  // (Stripe's webhooks are at-least-once) is a no-op past this point,
  // independent of whichever handler's own state machine it would have hit
  // (docs ADR 20260719-stripe-connect-orders; security review finding).
  // Belt-and-suspenders — every handler below keeps its own idempotent
  // guards too.
  //
  // Claim *before* handling, never around it: `hasNewerAccountUpdate` is
  // written to read a ledger that already contains the current event (it
  // excludes the event's own id), so reordering the two would break
  // `account.updated`'s only defense against out-of-order delivery. The
  // dispatch below is instead wrapped in a try/catch that gives the claim back
  // when a handler throws (PAY-M1) — release-on-failure rather than one outer
  // transaction around claim+dispatch, because every handler opens its own
  // `db.transaction` and an outer one would nest two-to-three levels of
  // savepoints whose behaviour under PGlite is untested.
  const claimed = await claimStripeWebhookEvent(db, {
    id: event.id,
    type: event.type,
    account: claimAccountId,
    occurredAt,
  });
  if (!claimed) {
    logOutcome("duplicate_event");
    return new Response(null, { status: 200 });
  }

  // Set by a handler that cannot apply this event *yet* — DiveDay's own refund
  // of the same money is mid-flight, or the payment it reverses has not
  // settled here. Answered like a failure (claim given back, non-2xx) so Stripe
  // delivers it again, but without paging anyone: nothing is wrong.
  let deferred = false;
  try {
    switch (event.type) {
      case "invoice.paid": {
        const { outcome, extra } = await handleInvoicePaid(db, event);
        if (outcome === "deferred") deferred = true;
        else logOutcome(outcome, extra);
        break;
      }
      case "invoice.voided": {
        logOutcome(await handleInvoiceVoided(db, event));
        break;
      }
      case "checkout.session.completed": {
        const session = checkoutSessionObjectSchema.safeParse(event.data.object);
        if (session.success) {
          await recordSessionCustomer(db, session.data, event.account, logOutcome);
          await recordSessionPaymentIntent(db, session.data, event.account, logOutcome);
        }
        // "completed" alone is not "paid": async payment methods complete the
        // session before the money settles. Only Stripe saying paid clears the
        // booking payment gate (docs ADR 20260721-checkout-at-booking).
        if (session.success && stripeSessionIsSettled(session.data)) {
          // A tip is a checkout too (issue #2718); `markCheckoutPaidBySessionId`
          // settles it without reaching the seat (ADR 20260726-post-trip-tipping).
          logOutcome(paidOutcome(await settleCheckoutPaid(db, session.data, event.account)));
        } else if (session.success) {
          logOutcome("payment_not_settled");
        } else {
          logOutcome("malformed_payload");
        }
        break;
      }
      case "checkout.session.async_payment_succeeded": {
        const session = checkoutSessionObjectSchema.safeParse(event.data.object);
        if (session.success) {
          await recordSessionCustomer(db, session.data, event.account, logOutcome);
          await recordSessionPaymentIntent(db, session.data, event.account, logOutcome);
          logOutcome(paidOutcome(await settleCheckoutPaid(db, session.data, event.account)));
        } else {
          logOutcome("malformed_payload");
        }
        break;
      }
      case "checkout.session.async_payment_failed": {
        const session = checkoutSessionObjectSchema.safeParse(event.data.object);
        if (session.success) {
          await recordSessionCustomer(db, session.data, event.account, logOutcome);
          // The counterpart to `async_payment_succeeded` above, and previously
          // the gap that left a delayed-notification payment stuck `pending`
          // forever (PAY-L1): the session had already emitted `completed` with
          // `payment_status: "unpaid"`, which settles nothing on purpose, and
          // nothing else ever arrived to close it out.
          //
          // Releases the local pending state without ever regressing settled
          // money: `markCheckoutPaymentFailedBySessionId` only matches a
          // `pending` row and touches no `booking_payments` row at all, so a
          // redelivery, or a failure event racing a completion, is a no-op.
          // A tip's failed payment closes it the same way (issue #2718).
          const checkout = await markCheckoutPaymentFailedBySessionId(
            db,
            session.data.id,
            event.account,
          );
          logOutcome(
            !checkout
              ? "session_not_found"
              : checkout.purpose === "tip"
                ? "tip_expired"
                : "checkout_payment_failed",
          );
        } else {
          logOutcome("malformed_payload");
        }
        break;
      }
      case "checkout.session.expired": {
        const session = checkoutSessionObjectSchema.safeParse(event.data.object);
        if (session.success) {
          await recordSessionCustomer(db, session.data, event.account, logOutcome);
          const checkout = await markCheckoutExpiredBySessionId(db, session.data.id, event.account);
          logOutcome(
            !checkout
              ? "session_not_found"
              : checkout.purpose === "tip"
                ? "tip_expired"
                : "checkout_expired",
          );
        } else {
          logOutcome("malformed_payload");
        }
        break;
      }
      case "account.updated": {
        const account = accountObjectSchema.safeParse(event.data.object);
        if (account.success) {
          // Refuse a chronologically stale delivery rather than last-write-wins
          // regressing charges_enabled (and the other flags) back to an older
          // value — the flag that gates order creation (security review
          // finding).
          const stale = await hasNewerAccountUpdate(db, account.data.id, event.id, occurredAt);
          if (stale) {
            logOutcome("stale_account_update", { account: account.data.id });
            break;
          }
          const restricted = await applyAccountUpdate(db, account.data);
          logOutcome("account_updated", { account: account.data.id, restricted });
        } else {
          logOutcome("malformed_payload");
        }
        break;
      }
      case "account.application.deauthorized": {
        if (event.account) {
          // Ordered against the shop's own `connected_at`, not applied blind:
          // Stripe retries this event for ~3 days and the claim is given back
          // on a failed handle, so a redelivery that lands *after* the owner
          // has reconnected must not re-disconnect a live account.
          const account = await disconnectShopStripeAccount(db, event.account, {
            deauthorizedAt: occurredAt,
          });
          // A row that is still connected means the shop reconnected after this
          // deauthorization happened, so the update deliberately matched nothing.
          logOutcome(
            account && account.disconnectedAt === null
              ? "stale_account_deauthorization"
              : "account_disconnected",
          );
        } else {
          logOutcome("missing_account");
        }
        break;
      }
      case "charge.refunded": {
        // A refund made anywhere — DiveDay's own, or one somebody made in the
        // shop's Stripe dashboard (ADR 20261009-stripe-reversals-reach-diveday).
        // Reconciled to Stripe's cumulative figure, so DiveDay's own refunds,
        // replays and out-of-order deliveries all add nothing.
        const charge = chargeObjectSchema.safeParse(event.data.object);
        const paymentIntentId = charge.success ? idOf(charge.data.payment_intent) : null;
        if (!charge.success) {
          logOutcome("malformed_payload");
        } else if (!event.account) {
          logOutcome("missing_account");
        } else if (!paymentIntentId) {
          // A charge with no PaymentIntent was never made by DiveDay.
          logOutcome("refund_target_not_found");
        } else {
          const outcome = await recordStripeChargeRefund(
            db,
            {
              stripeAccountId: event.account,
              paymentIntentId,
              amountRefundedCents:
                fromStripeAmountOrNull(charge.data.amount_refunded, charge.data.currency) ?? 0,
              chargeId: charge.data.id,
              occurredAt,
            },
            sourceLookup,
          );
          if (outcome.status === "deferred") {
            deferred = true;
          } else {
            logOutcome(
              outcome.status === "not_found"
                ? "refund_target_not_found"
                : `refund_${outcome.status}`,
            );
            // An order refund enqueued `order.refunded` for every connected
            // integration; drain it after the 200, as `invoice.paid` does.
            if (outcome.status === "order_refunded") dispatchIntegrationsAfterResponse();
          }
        }
        break;
      }
      case "charge.refund.updated": {
        logOutcome(await handleRefundUpdated(db, event, occurredAt, sourceLookup));
        break;
      }
      case "charge.dispute.created":
      case "charge.dispute.updated":
      case "charge.dispute.closed":
        logOutcome(await applyDisputeEvent(db, event, occurredAt, sourceLookup));
        break;
      case "payout.paid":
      case "payout.failed":
      case "payout.canceled": {
        // Money Stripe moved to the shop's bank, or tried to (ADR
        // 20261012-payouts-reach-diveday).
        logOutcome(await applyPayoutEvent(db, event, occurredAt, expectedLivemode));
        break;
      }
      default:
        // invoice.payment_failed and anything else: no local state change
        // today. (`checkout.session.async_payment_failed` left this branch in
        // PAY-L1 — it has a handler above.)
        logOutcome("unhandled_event_type");
        break;
    }
  } catch (error) {
    // The claim must not outlive a failed handle. Give it back so Stripe's own
    // retry actually re-reaches the handler, and answer non-2xx so Stripe
    // *does* retry rather than marking this delivery done (PAY-M1).
    //
    // Every handler this dispatch can reach is safely re-runnable:
    // `applyInvoicePaid`/`markOrderVoidedByInvoiceId` are transactional
    // and transition-gated, `markCheckoutPaidBySessionId` never overwrites a
    // recorded settled total and dedupes its promo redemption,
    // a tip's settlement early-returns once completed,
    // `markCheckoutExpiredBySessionId` and `markCheckoutPaymentFailedBySessionId` only
    // touch a `pending` row,
    // `recordStripeRefundFailure` writes one row per refund, reversing with it,
    // `applyStripeAccountStatus` is gated by `hasNewerAccountUpdate`, and
    // `disconnectShopStripeAccount` neither moves `disconnectedAt` on a row
    // that is already disconnected nor touches one reconnected since this
    // event's own `created` time, `recordStripeChargeRefund` only ever raises a
    // refunded total to Stripe's cumulative figure, and `recordStripeDispute`
    // and `recordStripePayout` each upsert one row per Stripe object ordered by
    // the event's `created` time.
    //
    // The two ordering checks above are what a release must not undermine, and
    // the reason it nulls `claimed_at` instead of deleting the row: the ledger
    // entry is *this* event's evidence for every **other** event's staleness
    // check, not only for its own. A deleted row let a failed newer
    // `account.updated` be overtaken by an older redelivery — fail-open on
    // `charges_enabled` (see `releaseStripeWebhookEventClaim`).
    //
    // Narrow race, accepted: a concurrent redelivery landing between the claim
    // and this release sees the claim, logs `duplicate_event` and returns 200
    // without handling. That delivery is then a no-op — but *this* one answers
    // 5xx, so Stripe retries it, and the retry finds the claim released and
    // runs the handler. The event is delayed, never dropped.
    const released = await releaseClaimAfterFailure(db, event, accountId);
    await reportToSentry(error, event, "handler");
    logOutcome("handler_failed", {
      claimReleased: released,
      errorCode: errorClassToken(error),
      ...errorCauseTokens(error),
    });
    return new Response(null, { status: 500 });
  }

  if (deferred) {
    // Released the same way a failed handle releases, for the same reason:
    // the retry must reach the handler. A release that fails is the one case a
    // retry cannot heal, so it is reported like the failure path reports it.
    const released = await releaseStripeWebhookEventClaim(db, event.id).catch((releaseError) =>
      reportToSentry(releaseError, event, "claim_release").then(() => false),
    );
    logOutcome("deferred", { claimReleased: released });
    return new Response(null, { status: 503 });
  }

  return new Response(null, { status: 200 });
}

/**
 * Give the claim back after a failed handle. Never lets the release mask the
 * original failure: a claim that could not be given back is the one case a
 * redelivery cannot self-heal, so it is reported in its own right, by class
 * and code, never message.
 */
async function releaseClaimAfterFailure(
  db: AppDb,
  event: { id: string; type: string },
  accountId: string | null,
): Promise<boolean> {
  try {
    return await releaseStripeWebhookEventClaim(db, event.id);
  } catch (releaseError) {
    await reportToSentry(releaseError, event, "claim_release");
    log("stripe_webhook.claim_release_failed", "error", {
      eventId: event.id,
      eventType: event.type,
      account: accountId,
      errorCode: errorClassToken(releaseError),
      ...errorCauseTokens(releaseError),
    });
    return false;
  }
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
    Boolean(process.env.STRIPE_WEBHOOK_SECRET?.trim()) ||
    platformKeyIsLive() ||
    process.env.VERCEL_ENV === "production"
  );
}
