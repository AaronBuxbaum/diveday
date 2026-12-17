import { log } from "@/lib/platform/log";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";

export type WebhookName = "stripe" | "billing" | "ses" | "sms" | "whatsapp" | "email_inbound";

/** One refused-delivery line per webhook and reason, per instance, per minute. */
const REFUSAL_REPORT_INTERVAL_MS = MINUTE_MS;

/** The map a junk flood writes into, so it is bounded anyway. */
const REFUSAL_KIND_LIMIT = 32;
const REFUSAL_OVERFLOW = "overflow";

/** Per instance; dies with it. */
const refusals = new Map<string, { lastReportedAt: number; swallowed: number }>();

/**
 * The line a webhook route writes when it refuses a delivery unread: a missing secret or topic, or a bad signature. `infra/lib/observability.ts` alarms on both; silent refusals once lost every payment confirmation.
 * `not_configured` is ours alone, so every one is written (`webhook.unconfigured`). Every other reason is what a stranger's `curl` gets, so `webhook.refused` is damped to one line per webhook and reason a minute, with `swallowed`.
 * `reason` is the verifier's code, never request content. Never throws.
 */
export function logWebhookRefusal(webhook: WebhookName, reason: string, now = nowMs()): void {
  try {
    if (reason === "not_configured") {
      log("webhook.unconfigured", "error", { webhook });
      return;
    }
    const kind = `${webhook}:${reason}`;
    const key = refusals.has(kind) || refusals.size < REFUSAL_KIND_LIMIT ? kind : REFUSAL_OVERFLOW;
    let bucket = refusals.get(key);
    if (!bucket) {
      bucket = { lastReportedAt: Number.NEGATIVE_INFINITY, swallowed: 0 };
      refusals.set(key, bucket);
    }
    bucket.swallowed += 1;
    const sinceLastReport = now - bucket.lastReportedAt;
    // A clock that moved backwards reports rather than suppressing.
    if (sinceLastReport >= 0 && sinceLastReport < REFUSAL_REPORT_INTERVAL_MS) return;
    const swallowed = bucket.swallowed;
    bucket.swallowed = 0;
    bucket.lastReportedAt = now;
    log("webhook.refused", "warn", { webhook, reason, swallowed });
  } catch {
    // Never the caller's problem: the refusal itself has already been decided.
  }
}

/** Tests only; the architecture guard refuses it elsewhere. */
export function __resetForTests(): void {
  refusals.clear();
}
