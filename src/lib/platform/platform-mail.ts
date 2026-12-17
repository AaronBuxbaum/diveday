import { type Environment, liveEnvironment } from "@/lib/platform/env";
/** DiveDay's own hosted mailboxes (ADR 20260726-hosted-mailboxes-for-platform-mail), not sent by the app. */

/** Not a named individual's address. */
export const SUPPORT_EMAIL = "support@dive.day";

export const SWITCH_EMAIL = "switch@dive.day"; // i18n-exempt: a mailbox address

/** Every shop is opened by hand from this inbox (ADR 20260925-shops-are-set-up-by-hand). */
export const ONBOARDING_EMAIL = "onboarding@dive.day";

export const ALERT_EMAIL = "alerts@dive.day";

/** `OPS_ALERT_EMAIL` overrides `ALERT_EMAIL`, so a fork or staging deploy mails its own inbox. */
export function alertRecipient(env: Environment = liveEnvironment()): string {
  return env.OPS_ALERT_EMAIL?.trim() || ALERT_EMAIL;
}

/** `FOUNDER_DIGEST_EMAIL` (ADR 20261007-founder-metrics), or null: the digest is then not sent. */
export function founderDigestRecipient(env: Environment = liveEnvironment()): string | null {
  return env.FOUNDER_DIGEST_EMAIL?.trim() || null;
}
