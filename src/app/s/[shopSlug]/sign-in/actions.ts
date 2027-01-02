"use server";

import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { sendDiverSignInMail } from "@/features/accounts/diver-sign-in";
import { defineTokenAction, go, publicDoor } from "@/features/platform/token-action";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { publicSignInPath } from "@/lib/public-site/public-routes";

function typedEmail(form: FormData): string | null {
  const parsed = z.string().trim().pipe(z.email().max(150)).safeParse(form.get("email"));
  return parsed.success ? parsed.data.toLowerCase() : null;
}

const sentPage = (shopSlug: string) => go(`${publicSignInPath(shopSlug)}?sent=1`);

/** Asks for a diver's sign-in link (ADR 20261125-diver-sign-in). */
export const requestDiverSignIn = defineTokenAction({
  door: publicDoor(z.string(), {
    limits: [
      {
        bucket: "diver-sign-in-ip",
        config: RATE_LIMITS.passwordResetRequestByIp,
        per: "address",
      },
      {
        bucket: "diver-sign-in-email",
        config: RATE_LIMITS.passwordResetRequestByEmail,
        per: ({ bound: shopSlug, form }) => {
          const email = typedEmail(form);
          return email && `${shopSlug}:${email}`;
        },
      },
    ],
    // A refusal is answered like a send: a stranger typing someone's address
    // over and over learns nothing, and mails nobody.
    limited: ({ bound: shopSlug }) => sentPage(shopSlug),
  }),
  run: async (shopSlug, _input, { form }) => {
    const email = typedEmail(form);
    if (email) {
      after(async () => {
        const db = await getDb();
        const shop = await getShopBySlug(db, shopSlug);
        if (shop) await sendDiverSignInMail(db, { shop, email });
      });
    }
    return sentPage(shopSlug);
  },
});
