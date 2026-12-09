"use server";

import { cookies } from "next/headers";
import { verifyCapability } from "@/db/accounts/capabilities";
import { startDiverSession } from "@/db/accounts/diver-sign-in";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { diverSessionCookie } from "@/features/accounts/diver-sign-in";
import { defineTokenAction, go, linkDoor } from "@/features/platform/token-action";
import {
  FIND_YOUR_BOOKING_PATH,
  publicProfilePath,
  publicSignInPath,
} from "@/lib/public-site/public-routes";

/**
 * Spends a diver's sign-in link and leaves the session in a cookie for that
 * shop's pages (ADR 20261125-diver-sign-in). A spent, expired or unknown link
 * lands on the shop's sign-in page with one line asking for a fresh one.
 */
export const redeemDiverSignIn = defineTokenAction({
  door: linkDoor,
  run: async (raw) => {
    const db = await getDb();
    const session = /^[A-Za-z0-9_-]{43}$/.test(raw)
      ? await startDiverSession(db, { token: raw })
      : null;
    const shopId =
      session?.shopId ??
      (raw ? (await verifyCapability(db, { purpose: "diver_sign_in", token: raw }))?.shopId : null);
    const shop = shopId ? await getShopById(db, shopId) : null;
    if (!shop) return go(FIND_YOUR_BOOKING_PATH);
    if (!session) return go(`${publicSignInPath(shop.slug)}?error=link`);
    (await cookies()).set(diverSessionCookie(shop.slug, session.token));
    return go(publicProfilePath(shop.slug));
  },
});
