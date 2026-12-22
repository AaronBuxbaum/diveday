"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canPerson } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import {
  billingConfigFromEnvironment,
  billingProviderFromEnvironment,
  checkoutSale,
  percentBillingFromEnvironment,
} from "@/features/money/billing";
import { pricingConfig } from "@/features/money/pricing-flags";
import {
  ensureShopBillingCustomer,
  getShopSubscription,
  holdsLiveSubscription,
  recordShopCheckoutSession,
  shopPricing,
  snapshotShopPricing,
} from "@/features/money/shop-subscriptions";
import { parseForm } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { publicAppUrl } from "@/lib/messages/notifications";
import { freeTimeEndsAt } from "@/lib/money/billing/standing";
import type { ShopCurrency } from "@/lib/money/money";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";

/**
 * The two doors out to Stripe from Settings > Billing (ADR 20261007-subscription-billing): Checkout
 * to add a card, the Customer Portal to change it, read invoices, or cancel.
 */

/** Codes the Billing page answers (`billingNoticeMessages`, `../sub-page-notices.ts`). */
export type BillingNotice = "not-configured" | "unavailable" | "demo" | "card-added" | "pending";

type BillingContext = {
  slug: string;
  shopId: string;
  shopName: string;
  email: string;
  isDemo: boolean;
  timezone: string;
  currency: ShopCurrency;
};

/**
 * The owner gate, re-read from live roles on every call — a server action can be invoked without
 * its page, so the page having rendered proves nothing.
 */
async function requireBillingOwner(): Promise<BillingContext> {
  const session = await requireStaffSession();
  const db = await getDb();
  const allowed = await canPerson(db, session.user.shopId, session.user.personId, "manageBilling");
  if (!allowed) {
    redirect(noticeUrl(shopPath(session.user.shopSlug), "billing-not-authorized"));
  }
  const shop = await getShopById(db, session.user.shopId);
  if (!shop) redirect(noticeUrl(shopPath(session.user.shopSlug), "billing-not-authorized"));
  return {
    slug: shop.slug,
    shopId: shop.id,
    shopName: shop.name,
    email: session.user.email,
    isDemo: shop.isDemo,
    timezone: shop.timezone,
    currency: shop.currency,
  };
}

/** The Portal form's one field: which door, the front one or straight to cancel. */
const portalForm = z.object({ intent: z.enum(["manage", "cancel"]).default("manage") });

function billingPath(slug: string): string {
  return shopPath(slug, "settings", "billing");
}

function refuse(slug: string, notice: BillingNotice): never {
  redirect(noticeUrl(billingPath(slug), notice));
}

/**
 * "Add a card": mint (or reuse) the shop's Stripe Customer, then open Checkout for the shop's
 * agreed terms (or the configured offer), with the first charge deferred to the end of a free term
 * DiveDay granted, if one is running.
 */
export const startBillingCheckoutAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const context = await requireBillingOwner();
    if (context.isDemo) refuse(context.slug, "demo");
    const provider = billingProviderFromEnvironment();
    const origin = publicAppUrl();
    if (!provider || !origin) refuse(context.slug, "not-configured");

    const db = ctx.db;
    const row = await getShopSubscription(db, context.shopId);
    const returnUrl = `${origin}${billingPath(context.slug)}`;

    if (row?.stripeCustomerId && holdsLiveSubscription(row)) {
      const portal = await provider.createPortalSession({
        customerId: row.stripeCustomerId,
        returnUrl,
      });
      if (portal.status !== "ok") refuse(context.slug, "unavailable");
      return land(portal.value);
    }

    // What Checkout sells (ADR 20261108-configured-pricing, H-20261220-percent-fee-in-shop-currency).
    const config = billingConfigFromEnvironment();
    const terms = shopPricing(row, pricingConfig());
    const sale = config
      ? checkoutSale(terms, config, percentBillingFromEnvironment(), context.currency)
      : null;
    if (!sale) refuse(context.slug, "not-configured");

    let customerId = row?.stripeCustomerId ?? null;
    if (!customerId) {
      const created = await provider.createCustomer({
        shopId: context.shopId,
        shopName: context.shopName,
        email: context.email,
      });
      if (created.status !== "ok") refuse(context.slug, "unavailable");
      customerId = await ensureShopBillingCustomer(db, context.shopId, created.value);
      if (!customerId) refuse(context.slug, "unavailable");
    }

    const previous = row?.stripeCheckoutSessionId ?? null;
    if (previous) {
      const settled = await provider.settleCheckoutSession(previous);
      if (settled.status !== "ok") refuse(context.slug, "unavailable");
      if (settled.value === "completed") refuse(context.slug, "pending");
    }

    // The numbers this Checkout sells, kept on the row before it opens, so the
    // subscription it starts is held to them whatever the environment says later.
    await snapshotShopPricing(db, context.shopId, terms);

    const now = nowDate();
    const checkout = await provider.createCheckoutSession({
      shopId: context.shopId,
      ...sale,
      customerId,
      successUrl: `${origin}${noticeUrl(billingPath(context.slug), "card-added")}`,
      cancelUrl: returnUrl,
      firstChargeAt: freeTimeEndsAt({
        now,
        timeZone: context.timezone,
        freeTermEndsOn: row?.freeTermEndsOn ?? null,
      }),
      now,
      replaces: previous,
    });
    if (checkout.status !== "ok") refuse(context.slug, "unavailable");
    const recorded = await recordShopCheckoutSession(db, context.shopId, {
      previous,
      sessionId: checkout.value.id,
    });
    if (!recorded) {
      // Another tab opened its own session in between: this one must never be paid.
      await provider.settleCheckoutSession(checkout.value.id);
      refuse(context.slug, "unavailable");
    }
    return land(checkout.value.url);
  },
});

/**
 * "Manage billing" and "Cancel plan": the Customer Portal, either at its front door or opened
 * straight on the cancel confirmation for the shop's live subscription.
 */
export const openBillingPortalAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const context = await requireBillingOwner();
    if (context.isDemo) refuse(context.slug, "demo");
    const provider = billingProviderFromEnvironment();
    const origin = publicAppUrl();
    if (!provider || !origin) refuse(context.slug, "not-configured");

    const db = ctx.db;
    const row = await getShopSubscription(db, context.shopId);
    if (!row?.stripeCustomerId) refuse(context.slug, "unavailable");

    const form = parseForm(portalForm, ctx.form);
    const wantsCancel = form.ok && form.data.intent === "cancel";
    const cancelSubscriptionId =
      wantsCancel && row.stripeSubscriptionId ? row.stripeSubscriptionId : undefined;
    const portal = await provider.createPortalSession({
      customerId: row.stripeCustomerId,
      returnUrl: `${origin}${billingPath(context.slug)}`,
      cancelSubscriptionId,
    });
    if (portal.status !== "ok") refuse(context.slug, "unavailable");
    return land(portal.value);
  },
});
