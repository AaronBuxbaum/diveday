"use server";

import { getDb } from "@/db/client";
import { unsubscribeByToken } from "@/features/messages/unsubscribe";
import { defineTokenAction, go, throttledLinkDoor } from "@/features/platform/token-action";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

/**
 * The one mutating step: `unsubscribeByToken` resolves the token to its one
 * kind and stops exactly that. Redirects back to the same page either way (a rate-limited tap adds
 * `?error=rate`, which only picks a sentence): an
 * invalid/unknown token and a successful unsubscribe both re-render from a
 * fresh DB read, never from a caller-controlled query flag, so nothing here can
 * be forged into a false confirmation.
 */
export const confirmUnsubscribe = defineTokenAction({
  door: throttledLinkDoor(
    "unsubscribe-token",
    RATE_LIMITS.accountTokenAction,
    (token) => `/unsubscribe/${token}?error=rate`,
  ),
  run: async (token) => {
    await unsubscribeByToken(await getDb(), { token });
    return go(`/unsubscribe/${token}`);
  },
});
