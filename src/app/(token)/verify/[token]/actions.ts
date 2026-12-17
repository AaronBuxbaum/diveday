"use server";

import { consumeAccountToken } from "@/db/accounts/account-tokens";
import { markEmailVerified } from "@/db/accounts/user-accounts";
import { getDb } from "@/db/client";
import { defineTokenAction, go, throttledLinkDoor } from "@/features/platform/token-action";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

/**
 * The one mutating step: atomically claims the token and marks the account verified in the same
 * transaction, so a failure between the two can never burn the one-time link without the account
 * actually ending up verified.
 */
export const confirmEmailVerification = defineTokenAction({
  door: throttledLinkDoor(
    "verify-token",
    RATE_LIMITS.accountTokenAction,
    (token) => `/verify/${token}`,
  ),
  run: async (token) => {
    const db = await getDb();
    const claimed = await db.transaction(async (tx) => {
      const claim = await consumeAccountToken(tx, { token, purpose: "email_verification" });
      if (!claim) return null;
      await markEmailVerified(tx, claim.userAccountId);
      return claim;
    });
    if (!claimed) return go(`/verify/${token}`);
    return go(`/verify/${token}?confirmed=1`);
  },
});
