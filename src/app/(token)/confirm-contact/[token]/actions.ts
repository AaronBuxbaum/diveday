"use server";

import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { consumeBookkeeperConfirmation } from "@/features/money/bookkeeper";
import { confirmContactLinkPath } from "@/features/people/contact-email-confirmation";
import { consumeShoreAlertConfirmation } from "@/features/safety/shore-alert-tokens";
import { consumeShopContactEmailConfirmation } from "@/features/shop-setup/shop-contact-email";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { nowDate } from "@/lib/time/clock";

/**
 * The one mutating step: claims the token and stamps the address confirmed in
 * one transaction (`consumeShopContactEmailConfirmation`), which also
 * re-checks that the shop still names the token's address. Every outcome
 * redirects back to the same page, which re-derives its state from the
 * database -- a spent token reads as confirmed, a stale one as unavailable --
 * so nothing here can be forged into a false success.
 */
export async function confirmContactEmail(token: string) {
  const ip = await clientIp();
  if (
    !(
      await checkRateLimit(
        rateLimitKey("confirm-contact-token", ip),
        RATE_LIMITS.accountTokenAction,
      )
    ).allowed
  ) {
    redirect(confirmContactLinkPath(token));
  }
  const db = await getDb();
  // Three token kinds, tried in turn as the page does: the front desk's, the
  // shore contact's (H-20261014-stale-roll-call-recipients), then the bookkeeper's (item 35, security review
  // B1), whose consume also tells the owners (second-pass N2). Each hash
  // lives in its own place.
  if (
    !(await consumeShopContactEmailConfirmation(db, { token })) &&
    !(await consumeShoreAlertConfirmation(db, { token }))
  ) {
    await consumeBookkeeperConfirmation(db, { token, now: nowDate() });
  }
  redirect(confirmContactLinkPath(token));
}
