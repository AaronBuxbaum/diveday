"use server";

import { getDb } from "@/db/client";
import { consumeBookkeeperConfirmation } from "@/features/money/bookkeeper";
import { confirmContactLinkPath } from "@/features/people/contact-email-confirmation";
import { defineTokenAction, go, throttledLinkDoor } from "@/features/platform/token-action";
import { consumeShoreAlertConfirmation } from "@/features/safety/shore-alert-tokens";
import { consumeShopContactEmailConfirmation } from "@/features/shop-setup/shop-contact-email";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { nowDate } from "@/lib/time/clock";

/**
 * The one mutating step: claims the token and stamps the address confirmed in
 * one transaction (`consumeShopContactEmailConfirmation`), which also
 * re-checks that the shop still names the token's address. Every outcome
 * lands back on the same page, which re-derives its state from the
 * database -- a spent token reads as confirmed, a stale one as unavailable --
 * so nothing here can be forged into a false success.
 */
export const confirmContactEmail = defineTokenAction({
  door: throttledLinkDoor(
    "confirm-contact-token",
    RATE_LIMITS.accountTokenAction,
    confirmContactLinkPath,
  ),
  run: async (token) => {
    const db = await getDb();
    // Three token kinds, tried in turn as the page does: the front desk's, the
    // shore contact's (H-20261014-stale-roll-call-recipients), then the
    // bookkeeper's, whose consume also tells the owners. Each hash lives in
    // its own place.
    if (
      !(await consumeShopContactEmailConfirmation(db, { token })) &&
      !(await consumeShoreAlertConfirmation(db, { token }))
    ) {
      await consumeBookkeeperConfirmation(db, { token, now: nowDate() });
    }
    return go(confirmContactLinkPath(token));
  },
});
