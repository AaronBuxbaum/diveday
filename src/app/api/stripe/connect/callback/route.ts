import { cookies } from "next/headers";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { getShopById } from "@/db/shop-setup/shops";
import { staffCallbackRoute } from "@/features/platform/staff-callback-route";
import { publicAppUrl } from "@/lib/messages/notifications";
import {
  connectProviderFromEnvironment,
  STRIPE_CONNECT_STATE_COOKIE,
  stripeConnectCallbackUrl,
} from "@/lib/money/payments/connect";

/**
 * Stripe's one fixed OAuth redirect target. The signed-in staff session and
 * state cookie identify the initiating shop after Stripe returns.
 */
export const GET = staffCallbackRoute({
  allow: "managePaymentSettings",
  refusal: "not-authorized",
  landing: ["settings"],
  run: async ({ request, db, session, land }) => {
    const url = new URL(request.url);

    const cookieStore = await cookies();
    const expectedState = cookieStore.get(STRIPE_CONNECT_STATE_COOKIE)?.value;
    cookieStore.delete(STRIPE_CONNECT_STATE_COOKIE);

    // A demo shop is never connected through OAuth: anyone can own one, and a
    // real connection would let it manage genuine money it can't reconcile. The
    // one Stripe account a demo ever holds is the canonical demo's test-mode
    // account, written from configuration by `syncDemoStripeAccount` and only
    // ever called with the test-mode key (ADR 20261009-demo-test-mode-payments);
    // every other demo stays "not connected", and `getShopStripeAccount` hides
    // any demo account a live key would reach.
    const shop = await getShopById(db, session.user.shopId);
    if (shop?.isDemo) {
      return land("connect-failed");
    }

    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (error || !code || !state || !expectedState || state !== expectedState) {
      return land("connect-failed");
    }

    const appHost = publicAppUrl();
    if (!appHost) {
      return land("not-configured");
    }

    const provider = connectProviderFromEnvironment();
    const result = await provider.exchangeCode(code, stripeConnectCallbackUrl(appHost));
    if (result.status !== "connected") {
      return land("connect-failed");
    }

    await upsertShopStripeAccount(db, session.user.shopId, result.stripeAccountId);
    const status = await provider.retrieveAccountStatus(result.stripeAccountId);
    if (status.status === "ok") {
      await setShopStripeAccountStatus(db, result.stripeAccountId, {
        chargesEnabled: status.account.chargesEnabled,
        payoutsEnabled: status.account.payoutsEnabled,
        detailsSubmitted: status.account.detailsSubmitted,
        defaultCurrency: status.account.defaultCurrency,
      });
    }

    return land("connected");
  },
});
