"use server";
import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { getAuth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import { sendMagicSignInMail } from "@/features/accounts/email-sign-in";
import { single } from "@/features/platform/form-parse";
import { definePublicAction } from "@/features/platform/public-action";
import { go } from "@/features/platform/token-action";
import { publicAppUrl } from "@/lib/messages/notifications";
import { toEmail } from "@/lib/people/email";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { shopPath } from "@/lib/platform/staff-notices";

const sent = () => go("/email-sign-in?sent=1");
const refused = () => go("/email-sign-in?error=1");

export const requestMagicSignIn = definePublicAction({
  input: z.object({ email: single(z.string().trim().email().max(150).transform(toEmail)) }),
  invalid: sent,
  limits: [
    { bucket: "magic-sign-in-ip", config: RATE_LIMITS.passwordResetRequestByIp, per: "address" },
    {
      bucket: "magic-sign-in-email",
      config: RATE_LIMITS.passwordResetRequestByEmail,
      per: ({ email }) => email,
    },
  ],
  limited: sent,
  run: async ({ email }) => {
    if (publicAppUrl())
      after(async () => {
        await sendMagicSignInMail(await getDb(), toEmail(email));
      });
    return sent();
  },
});

/** GET renders a confirmation only. Email scanners cannot spend a link or create a session. */
export const redeemMagicSignIn = definePublicAction({
  input: z.object({ token: single(z.string()) }),
  invalid: refused,
  limits: "spent-by-auth-endpoint",
  run: async ({ token }) => {
    let result: Awaited<
      ReturnType<Awaited<ReturnType<typeof getAuth>>["api"]["signInDiveDayMagicLink"]>
    >;
    try {
      result = await (await getAuth()).api.signInDiveDayMagicLink({
        body: { token },
        headers: await headers(),
      });
    } catch (error) {
      if (error instanceof APIError) return refused();
      throw error;
    }
    if (result.pending) return go("/sign-in?error=two-factor");
    return go(result.shopSlug ? shopPath(result.shopSlug) : "/shop");
  },
});
