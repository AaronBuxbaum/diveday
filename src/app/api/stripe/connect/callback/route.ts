import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { canPersonManagePaymentSettings } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import { publicAppUrl } from "@/lib/messages/notifications";
import {
  connectProviderFromEnvironment,
  STRIPE_CONNECT_STATE_COOKIE,
  stripeConnectCallbackUrl,
} from "@/lib/money/payments/connect";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * Stripe's one fixed OAuth redirect target. The signed-in staff session and
 * state cookie identify the initiating shop after Stripe returns.
 */
export async function GET(request: Request) {
  const session = await requireStaffSession();
  const settingsUrl = new URL(shopPath(session.user.shopSlug, "settings"), request.url);
  const url = new URL(request.url);

  const cookieStore = await cookies();
  const expectedState = cookieStore.get(STRIPE_CONNECT_STATE_COOKIE)?.value;
  cookieStore.delete(STRIPE_CONNECT_STATE_COOKIE);

  const dbForShop = await getDb();

  // Re-check against live roles, not just the session that started the OAuth
  // round trip (H-20260724-staff-role-reach, ADR 20260724-role-authorization): the state cookie is
  // valid for up to ten minutes, long enough for the initiator to be
  // demoted or disabled before Stripe redirects back.
  const canPayments = await canPersonManagePaymentSettings(
    dbForShop,
    session.user.shopId,
    session.user.personId,
  );
  if (!canPayments) {
    settingsUrl.searchParams.set("notice", "not-authorized");
    return NextResponse.redirect(settingsUrl);
  }

  // A demo shop is never connected through OAuth: anyone can own one, and a
  // real connection would let it manage genuine money it can't reconcile. The
  // one Stripe account a demo ever holds is the canonical demo's test-mode
  // account, written from configuration by `syncDemoStripeAccount` and only
  // ever called with the test-mode key (ADR 20261009-demo-test-mode-payments);
  // every other demo stays "not connected", and `getShopStripeAccount` hides
  // any demo account a live key would reach.
  const shop = await getShopById(dbForShop, session.user.shopId);
  if (shop?.isDemo) {
    settingsUrl.searchParams.set("notice", "connect-failed");
    return NextResponse.redirect(settingsUrl);
  }

  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (error || !code || !state || !expectedState || state !== expectedState) {
    settingsUrl.searchParams.set("notice", "connect-failed");
    return NextResponse.redirect(settingsUrl);
  }

  const appHost = publicAppUrl();
  if (!appHost) {
    settingsUrl.searchParams.set("notice", "not-configured");
    return NextResponse.redirect(settingsUrl);
  }

  const provider = connectProviderFromEnvironment();
  const result = await provider.exchangeCode(code, stripeConnectCallbackUrl(appHost));
  if (result.status !== "connected") {
    settingsUrl.searchParams.set("notice", "connect-failed");
    return NextResponse.redirect(settingsUrl);
  }

  const db = await getDb();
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

  settingsUrl.searchParams.set("notice", "connected");
  return NextResponse.redirect(settingsUrl);
}
