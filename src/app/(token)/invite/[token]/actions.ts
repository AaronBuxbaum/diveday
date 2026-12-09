"use server";

import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { getAuth } from "@/db/accounts/auth";
import { claimStaffInvite, getAccountContact } from "@/db/accounts/user-accounts";
import { getDb } from "@/db/client";
import { defineTokenAction, go, throttledLinkDoor } from "@/features/platform/token-action";
import { hashPassword } from "@/lib/accounts/password-hashing";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { type PasswordConfirmErrorCode, passwordConfirmSchema } from "@/lib/shop-setup/onboarding";

/**
 * Consumes the invite token and activates the account atomically — a
 * failure between the two must not burn a one-time link while leaving the
 * account stuck `invited` (mirrors submitPasswordReset's same reasoning) —
 * then signs the new staff member straight into their shop.
 */
export const acceptStaffInvite = defineTokenAction({
  door: throttledLinkDoor(
    "invite-token",
    RATE_LIMITS.accountTokenAction,
    (token) => `/invite/${token}?error=rate`,
  ),
  run: async (token, _input, { form }) => {
    const base = `/invite/${token}`;
    const parsed = passwordConfirmSchema.safeParse(Object.fromEntries(form));
    if (!parsed.success) {
      const code: PasswordConfirmErrorCode | "invalid_input" =
        (parsed.error.issues[0]?.message as PasswordConfirmErrorCode | undefined) ??
        "invalid_input";
      return go(`${base}?error=${encodeURIComponent(code)}`);
    }

    const db = await getDb();
    // Hashed before the transaction opens — bcrypt's cost factor is deliberately
    // slow, and there's no reason to hold the transaction (and its row locks)
    // open for it.
    const hashedPassword = await hashPassword(parsed.data.password);
    const claimed = await claimStaffInvite(db, { token, hashedPassword });
    if (!claimed) return go(base);

    const account = await getAccountContact(db, claimed.userAccountId);
    if (!account) return go(base);

    try {
      const auth = await getAuth();
      const signedIn = await auth.api.signInDiveDayCredentials({
        body: { email: account.email, password: parsed.data.password },
        headers: await headers(),
      });
      if (signedIn.pending) return go("/sign-in?error=two-factor");
    } catch (error) {
      if (error instanceof APIError) return go("/sign-in");
      throw error;
    }
    return go(`/shop/${account.shopSlug}`);
  },
});
