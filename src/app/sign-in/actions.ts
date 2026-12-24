"use server";

import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { z } from "zod";
import { getAuth } from "@/db/accounts/auth";
import { isBoatTagReturn } from "@/features/crew-and-boats/boat-tag";
import { formValue, single } from "@/features/platform/form-parse";
import { definePublicAction } from "@/features/platform/public-action";
import { go } from "@/features/platform/token-action";
import { isOfflineManifestReturn } from "@/lib/boarding/offline-manifest-identity";
import { safeShopReturnPath, shopPath } from "@/lib/platform/staff-notices";

// Rate limiting lives in the custom credentials plugin's endpoint handler
// (src/db/accounts/auth.ts), not here — it runs for every credentials attempt regardless of entry
// path (this page's action, or a direct POST to /api/auth/sign-in/diveday-credentials, if a route
// ever mounts the handler), so it is the one chokepoint that can't be bypassed.
const signInForm = z.object({
  email: z.string().default(""),
  password: z.string().default(""),
  callbackUrl: formValue(),
});

const codeForm = z.object({
  totpCode: single(z.string().catch(""), ""),
  callbackUrl: formValue(),
});

/**
 * Where a signed-in staffer lands: the page the edge bounced them from when it
 * is inside their own shop (`safeShopReturnPath` refuses another origin,
 * another shop and traversal), else their shop's home, else `/shop`.
 */
function landingPath(
  shopSlug: string | null | undefined,
  callback: FormDataEntryValue | null,
): string {
  // A phone signed out with roll call waiting goes back to its saved boats.
  if (typeof callback === "string" && isOfflineManifestReturn(callback)) return callback;
  // A boat's tag tapped signed out goes back to the tag, which checks the shop itself.
  if (typeof callback === "string" && isBoatTagReturn(callback)) return callback;
  if (!shopSlug) return "/shop";
  return (
    safeShopReturnPath(shopSlug, typeof callback === "string" ? callback : null) ??
    shopPath(shopSlug)
  );
}

/** A refusal's sign-in URL, still carrying the page the staffer was headed to. */
function signInPath(error: string, callback: FormDataEntryValue | null): string {
  const query = new URLSearchParams({ error });
  if (
    typeof callback === "string" &&
    (callback.startsWith("/shop/") ||
      isOfflineManifestReturn(callback) ||
      isBoatTagReturn(callback))
  )
    query.set("callbackUrl", callback);
  return `/sign-in?${query}`;
}

export const authenticate = definePublicAction({
  input: signInForm,
  invalid: ({ form }) => go(signInPath("1", form.get("callbackUrl"))),
  limits: "spent-by-auth-endpoint",
  run: async ({ email, password, callbackUrl }) => {
    const auth = await getAuth();
    try {
      const signedIn = await auth.api.signInDiveDayCredentials({
        body: { email, password },
        headers: await headers(),
      });
      if (signedIn.pending) return go(signInPath("two-factor", callbackUrl));
      return go(landingPath(signedIn.shopSlug, callbackUrl));
    } catch (error) {
      if (error instanceof APIError) return go(signInPath("1", callbackUrl));
      throw error;
    }
  },
});

/** The code step accepts no account identity or password. */
export const confirmSignIn = definePublicAction({
  input: codeForm,
  limits: "spent-by-auth-endpoint",
  run: async ({ totpCode, callbackUrl }) => {
    const auth = await getAuth();
    const result = await auth.api.completeDiveDaySignIn({
      body: { totpCode },
      headers: await headers(),
    });
    if (result.status === "invalid_code") return go(signInPath("invalid-code", callbackUrl));
    if (result.status === "rate_limited") return go(signInPath("rate-limit", callbackUrl));
    if (result.status !== "signed_in") return go(signInPath("restart", callbackUrl));
    return go(landingPath(result.shopSlug, callbackUrl));
  },
});

export const cancelSignIn = definePublicAction({
  limits: "nothing-to-guard",
  run: async () => {
    const auth = await getAuth();
    await auth.api.cancelDiveDaySignIn({ headers: await headers() });
    return go("/sign-in");
  },
});
