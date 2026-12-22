import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { staffCallbackRoute } from "@/features/platform/staff-callback-route";
import { publicAppUrl } from "@/lib/messages/notifications";
import {
  connectProviderFromEnvironment,
  STRIPE_CONNECT_STATE_COOKIE,
  stripeConnectCallbackUrl,
} from "@/lib/money/payments/connect";
import { runtimeMode } from "@/lib/platform/runtime-mode";

/**
 * Kicks off Standard Stripe Connect OAuth: a random state nonce goes into a
 * short-lived httpOnly cookie and as the OAuth `state` param, so the callback
 * can reject a forged redirect (docs ADR 20260719-stripe-connect-orders).
 */
export const GET = staffCallbackRoute({
  allow: "managePaymentSettings",
  refusal: "not-authorized",
  landing: ["settings"],
  run: async ({ land }) => {
    const appHost = publicAppUrl();
    if (!appHost) {
      return land("not-configured");
    }

    const provider = connectProviderFromEnvironment();
    const redirectUri = stripeConnectCallbackUrl(appHost);
    const state = crypto.randomUUID();
    const authorizeUrl = provider.authorizeUrl({ redirectUri, state });
    if (!authorizeUrl) {
      return land("not-configured");
    }

    const cookieStore = await cookies();
    cookieStore.set(STRIPE_CONNECT_STATE_COOKIE, state, {
      httpOnly: true,
      secure: runtimeMode().secureCookies,
      sameSite: "lax",
      maxAge: 600,
    });
    return NextResponse.redirect(authorizeUrl);
  },
});
