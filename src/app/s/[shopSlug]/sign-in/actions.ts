"use server";

import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { sendDiverSignInMail } from "@/features/accounts/diver-sign-in";
import { defineTokenAction, go, publicDoor } from "@/features/platform/token-action";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { publicSignInPath } from "@/lib/public-site/public-routes";

/**
 * Asks for a diver's sign-in link (ADR 20261125-diver-sign-in). Every outcome
 * lands on the same "check your email" page, mail or no mail,
 * so the page never says whether an address is on file. The send runs after
 * the response, so its timing says nothing either.
 */
export const requestDiverSignIn = defineTokenAction({
  door: publicDoor(z.string()),
  run: async (shopSlug, _input, { form: formData }) => {
    const parsed = z.string().trim().email().max(150).safeParse(formData.get("email"));
    const sentPath = `${publicSignInPath(shopSlug)}?sent=1`;
    if (!parsed.success) return go(sentPath);
    const email = parsed.data.toLowerCase();
    const ip = await clientIp();
    const limits = await Promise.all([
      checkRateLimit(rateLimitKey("diver-sign-in-ip", ip), RATE_LIMITS.passwordResetRequestByIp),
      checkRateLimit(
        rateLimitKey("diver-sign-in-email", `${shopSlug}:${email}`),
        RATE_LIMITS.passwordResetRequestByEmail,
      ),
    ]);
    // A refusal is answered like a send: a stranger typing someone's address
    // over and over learns nothing, and mails nobody.
    if (limits.every((limit) => limit.allowed)) {
      after(async () => {
        const db = await getDb();
        const shop = await getShopBySlug(db, shopSlug);
        if (shop) await sendDiverSignInMail(db, { shop, email });
      });
    }
    return go(sentPath);
  },
});
