"use server";

import { after } from "next/server";
import { z } from "zod";
import { DisabledAccountError, issueAccountToken } from "@/db/accounts/account-tokens";
import { findActiveAccountByEmail } from "@/db/accounts/user-accounts";
import { getDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { recovered } from "@/features/platform/action-failure";
import { definePublicAction } from "@/features/platform/public-action";
import { go } from "@/features/platform/token-action";
import { toDiverLocale } from "@/i18n/settings";
import { resetPasswordLinkPath } from "@/lib/accounts/account-tokens";
import { publicAppUrl } from "@/lib/messages/notifications";
import { toEmail } from "@/lib/people/email";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";

const requestSchema = z.object({
  email: z.string().trim().pipe(z.email().max(150)).transform(toEmail),
});

const sent = () => go("/forgot-password?sent=1");

/**
 * Always redirects to the same generic confirmation, whether the email matched an account or not —
 * a password-reset request must never become an oracle for which emails are registered (CR-013's
 * "never reveal which dimension tripped" rule, applied here to account existence).
 */
export const requestPasswordReset = definePublicAction({
  input: requestSchema,
  invalid: sent,
  limits: [
    {
      bucket: "password-reset-ip",
      config: RATE_LIMITS.passwordResetRequestByIp,
      per: "address",
    },
    {
      bucket: "password-reset-email",
      config: RATE_LIMITS.passwordResetRequestByEmail,
      per: ({ email }) => email,
    },
  ],
  limited: sent,
  run: async ({ email }) => {
    const db = await getDb();
    const account = await findActiveAccountByEmail(db, email);
    const origin = publicAppUrl();
    if (account) {
      after(async () => {
        const issued = await issueAccountToken(db, {
          userAccountId: account.id,
          purpose: "password_reset",
        }).catch((error: unknown) => {
          // Disabled between the lookup and here: the page said "sent" either way, so send nothing.
          if (error instanceof DisabledAccountError) return null;
          throw error;
        });
        if (!issued) return;
        await recovered("password_reset_email", null, () =>
          sendNotification(db, {
            kind: "password_reset_request",
            userAccountId: account.id,
            tokenId: issued.tokenId,
            shopId: account.shopId,
            to: account.email,
            locale: toDiverLocale(account.defaultLocale),
            ownerName: account.ownerName,
            resetUrl: new URL(resetPasswordLinkPath(issued.token), `${origin}/`).toString(),
            expiresAt: issued.expiresAt,
            timezone: account.timezone,
          }),
        );
      });
    }

    return sent();
  },
});
