import { and, eq, inArray, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import { shopSubscriptions, shops } from "@/db/schema/index";
import type { BillingEventEffect } from "@/features/money/billing";
import { recordShopMilestone } from "@/features/reports/founder-metrics";
import {
  configuredPricing,
  effectivePricing,
  type PlanTerms,
  type PricingConfig,
  type PricingPlan,
  type PricingPlanSource,
  type StoredPricing,
  termsFor,
} from "@/lib/money/billing/pricing-plans";
import type { SubscriptionSnapshot } from "@/lib/money/billing/standing";
import { isOneOf } from "@/lib/platform/is-one-of";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * `applyBillingEffect`, the billing webhook, is the only writer of the subscription's state. Every
 * read and write is keyed by the shop or the Stripe customer id, never an id an event merely claims.
 */

export type ShopSubscriptionRow = typeof shopSubscriptions.$inferSelect;

export async function getShopSubscription(
  db: DbExecutor,
  shopId: string,
): Promise<ShopSubscriptionRow | null> {
  const [row] = await db
    .select()
    .from(shopSubscriptions)
    .where(eq(shopSubscriptions.shopId, shopId))
    .limit(1);
  return row ?? null;
}

/** The subscription the standing reads, or null when Stripe has told us of none. */
export function subscriptionSnapshot(row: ShopSubscriptionRow | null): SubscriptionSnapshot | null {
  if (!row?.stripeSubscriptionId || !row.stripeStatus) return null;
  return {
    status: row.stripeStatus,
    currentPeriodEnd: row.currentPeriodEnd,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
  };
}

/** The first recorded customer wins; null when another shop's row already holds the id. */
export async function ensureShopBillingCustomer(
  db: AppDb,
  shopId: string,
  stripeCustomerId: string,
): Promise<string | null> {
  const now = nowDate();
  try {
    const [row] = await db
      .insert(shopSubscriptions)
      .values({ shopId, stripeCustomerId, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: shopSubscriptions.shopId,
        set: {
          stripeCustomerId: sql`coalesce(${shopSubscriptions.stripeCustomerId}, excluded.stripe_customer_id)`,
          updatedAt: now,
        },
      })
      .returning({ stripeCustomerId: shopSubscriptions.stripeCustomerId });
    return row?.stripeCustomerId ?? stripeCustomerId;
  } catch (error) {
    if (violatesUniqueIndex(error, "shop_subscriptions_stripe_customer_unique")) return null;
    throw error;
  }
}

/**
 * Only if the row still holds `previous` or this very session, so at most one open session per shop
 * can start a subscription; two tabs handed the same session by the idempotency key both succeed.
 */
export async function recordShopCheckoutSession(
  db: AppDb,
  shopId: string,
  input: { previous: string | null; sessionId: string },
): Promise<boolean> {
  const [row] = await db
    .update(shopSubscriptions)
    .set({ stripeCheckoutSessionId: input.sessionId, updatedAt: nowDate() })
    .where(
      and(
        eq(shopSubscriptions.shopId, shopId),
        or(
          input.previous === null
            ? isNull(shopSubscriptions.stripeCheckoutSessionId)
            : eq(shopSubscriptions.stripeCheckoutSessionId, input.previous),
          eq(shopSubscriptions.stripeCheckoutSessionId, input.sessionId),
        ),
      ),
    )
    .returning({ shopId: shopSubscriptions.shopId });
  return Boolean(row);
}

/** A linked subscription with no status yet, or one still `incomplete`, counts: never a second Checkout. */
export function holdsLiveSubscription(row: ShopSubscriptionRow | null): boolean {
  if (!row?.stripeSubscriptionId) return false;
  return row.stripeStatus === null || !isEndedStatus(row.stripeStatus);
}

/** Statuses after which a subscription is over, and a new one may take its place. */
const ENDED_STATUSES = ["canceled", "incomplete_expired"] as const;

function isEndedStatus(status: string): boolean {
  return isOneOf(ENDED_STATUSES, status);
}

export type BillingEffectOutcome =
  | "linked"
  | "subscription_updated"
  | "first_paid"
  | "already_paid"
  | "zero_amount"
  | "customer_not_found"
  | "tenant_mismatch"
  | "stale_event"
  | "foreign_subscription"
  | "subscription_claimed_elsewhere"
  | "subscription_not_linked"
  | "ignored"
  | "malformed";

/**
 * The shop is found by the Stripe customer id alone; a refusal is logged and acknowledged, not
 * retried. The staleness guard sits in the `UPDATE`'s own `WHERE`, so concurrent deliveries cannot
 * both pass a read-then-write.
 */
export async function applyBillingEffect(
  executor: DbExecutor,
  effect: BillingEventEffect,
): Promise<BillingEffectOutcome> {
  if (effect.kind === "ignored") return "ignored";
  if (effect.kind === "malformed") return "malformed";

  const [row] = await executor
    .select()
    .from(shopSubscriptions)
    .where(eq(shopSubscriptions.stripeCustomerId, effect.customerId))
    .limit(1);
  if (!row) return "customer_not_found";
  if ("shopIdClaim" in effect && effect.shopIdClaim && effect.shopIdClaim !== row.shopId) {
    return "tenant_mismatch";
  }

  const now = nowDate();
  const sameCustomer = eq(shopSubscriptions.stripeCustomerId, effect.customerId);
  // Replaced only by itself or once ended: a second subscription from a race is refused for a person to refund.
  const mayHoldSubscription = (subscriptionId: string) =>
    or(
      isNull(shopSubscriptions.stripeSubscriptionId),
      eq(shopSubscriptions.stripeSubscriptionId, subscriptionId),
      inArray(shopSubscriptions.stripeStatus, [...ENDED_STATUSES]),
    );

  const change: Exclude<BillingEventEffect, { kind: "ignored" | "malformed" }> = effect;
  try {
    return await executor.transaction(async (db): Promise<BillingEffectOutcome> => {
      switch (change.kind) {
        case "checkout_completed": {
          // The session that just completed can no longer start anything.
          await db
            .update(shopSubscriptions)
            .set({ stripeCheckoutSessionId: null, updatedAt: now })
            .where(
              and(sameCustomer, eq(shopSubscriptions.stripeCheckoutSessionId, change.sessionId)),
            );
          // Checkout only links: state belongs to the subscription events, which may land before this.
          const [linked] = await db
            .update(shopSubscriptions)
            .set({
              stripeSubscriptionId: change.subscriptionId,
              subscriptionCurrency: change.currency,
              subscribedAt: now,
              updatedAt: now,
            })
            .where(and(sameCustomer, isNull(shopSubscriptions.stripeSubscriptionId)))
            .returning({ shopId: shopSubscriptions.shopId });
          if (linked) return "linked";
          const [current] = await db
            .select({
              subscriptionId: shopSubscriptions.stripeSubscriptionId,
              status: shopSubscriptions.stripeStatus,
            })
            .from(shopSubscriptions)
            .where(sameCustomer)
            .limit(1);
          if (current?.subscriptionId === change.subscriptionId) return "linked";
          if (current?.status && isEndedStatus(current.status)) return "linked";
          return "foreign_subscription";
        }
        case "subscription_changed": {
          const [updated] = await db
            .update(shopSubscriptions)
            .set({
              stripeSubscriptionId: change.subscriptionId,
              stripeStatus: change.status,
              currentPeriodEnd: change.currentPeriodEnd,
              cancelAtPeriodEnd: change.cancelAtPeriodEnd,
              subscriptionCurrency:
                change.currency === null
                  ? sql`case when ${shopSubscriptions.stripeSubscriptionId} = ${change.subscriptionId}
                then ${shopSubscriptions.subscriptionCurrency} end`
                  : change.currency,
              lastSubscriptionEventAt: change.occurredAt,
              // The card-added instant, the floor under billed money: the
              // earliest word of this subscription, restarted by a new one.
              subscribedAt: sql`case
              when ${shopSubscriptions.subscribedAt} is null
                or ${shopSubscriptions.stripeSubscriptionId} is distinct from ${change.subscriptionId}
              then ${change.occurredAt.toISOString()}::timestamptz
              else least(${shopSubscriptions.subscribedAt}, ${change.occurredAt.toISOString()}::timestamptz)
            end`,
              updatedAt: now,
            })
            .where(
              and(
                sameCustomer,
                mayHoldSubscription(change.subscriptionId),
                // Ordering applies within one subscription; a new subscription
                // after an ended one starts its own clock.
                or(
                  isNull(shopSubscriptions.lastSubscriptionEventAt),
                  ne(shopSubscriptions.stripeSubscriptionId, change.subscriptionId),
                  lte(shopSubscriptions.lastSubscriptionEventAt, change.occurredAt),
                ),
                // An ended subscription stays ended. Stripe stamps events to the
                // second, so "updated: active" and "deleted" can share a
                // timestamp and arrive in either order; only another ended
                // status may follow an ended one on the same subscription.
                isEndedStatus(change.status)
                  ? undefined
                  : or(
                      isNull(shopSubscriptions.stripeStatus),
                      ne(shopSubscriptions.stripeSubscriptionId, change.subscriptionId),
                      notInArray(shopSubscriptions.stripeStatus, [...ENDED_STATUSES]),
                    ),
              ),
            )
            .returning({ shopId: shopSubscriptions.shopId });
          if (updated) return "subscription_updated";
          const [current] = await db
            .select({ subscriptionId: shopSubscriptions.stripeSubscriptionId })
            .from(shopSubscriptions)
            .where(sameCustomer)
            .limit(1);
          return current?.subscriptionId === change.subscriptionId
            ? "stale_event"
            : "foreign_subscription";
        }
        case "invoice_paid": {
          // A $0 invoice — the one Stripe issues when a deferred subscription
          // starts — is not a paid month, and adds nothing.
          if (change.amountPaid <= 0) return "zero_amount";
          // An invoice that beats its subscription's events is answered "not linked" and retried.
          if (row.stripeSubscriptionId === null) return "subscription_not_linked";
          if (row.stripeSubscriptionId !== change.subscriptionId) return "foreign_subscription";
          const sameSubscription = and(
            sameCustomer,
            eq(shopSubscriptions.stripeSubscriptionId, change.subscriptionId),
          );
          // Adds once: the ledger claims each delivery first, and a failure rolls the increment back.
          return await db.transaction(async (tx) => {
            await tx
              .update(shopSubscriptions)
              .set({
                paidTotalCents: sql`${shopSubscriptions.paidTotalCents} + ${change.amountPaid}`,
                updatedAt: now,
              })
              .where(sameSubscription);
            if (row.firstPaidAt) return "already_paid" as const;
            const [first] = await tx
              .update(shopSubscriptions)
              .set({ firstPaidAt: change.paidAt, updatedAt: now })
              .where(and(sameSubscription, isNull(shopSubscriptions.firstPaidAt)))
              .returning({ shopId: shopSubscriptions.shopId });
            if (!first) return "already_paid" as const;
            // The funnel's activation step (ADR 20261007-founder-metrics).
            await recordShopMilestone(tx, {
              shopId: first.shopId,
              milestone: "first_paid_month",
              at: change.paidAt,
            });
            return "first_paid" as const;
          });
        }
      }
    });
  } catch (error) {
    // Another shop's row holds the id: retrying cannot change that, and the savepoint keeps the webhook's transaction usable.
    if (violatesUniqueIndex(error, "shop_subscriptions_stripe_subscription_unique"))
      return "subscription_claimed_elsewhere";
    throw error;
  }
}

export type SetFreeTermOutcome =
  | { status: "set"; shopId: string; hasLiveSubscription: boolean }
  | { status: "no_such_shop" }
  | { status: "invalid_date" };

/**
 * Free through `endsOn`, inclusive, in the shop's zone. DiveDay's record only: with a card added,
 * the first charge date lives at Stripe too.
 */
export async function setShopFreeTerm(
  db: AppDb,
  input: { shopSlug: string; endsOn: CalendarDate | null },
): Promise<SetFreeTermOutcome> {
  if (input.endsOn !== null && !isValidCalendarDate(input.endsOn)) {
    return { status: "invalid_date" };
  }
  const [shop] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(eq(shops.slug, input.shopSlug))
    .limit(1);
  if (!shop) return { status: "no_such_shop" };
  const now = nowDate();
  const [row] = await db
    .insert(shopSubscriptions)
    .values({ shopId: shop.id, freeTermEndsOn: input.endsOn, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: shopSubscriptions.shopId,
      set: { freeTermEndsOn: input.endsOn, updatedAt: now },
    })
    .returning();
  const live =
    !!row?.stripeSubscriptionId && row.stripeStatus !== null && !isEndedStatus(row.stripeStatus);
  return { status: "set", shopId: shop.id, hasLiveSubscription: live };
}

function storedPricing(row: ShopSubscriptionRow | null): StoredPricing | null {
  if (!row) return null;
  return {
    plan: row.pricingPlan,
    source: row.pricingPlanSource,
    monthlyCents: row.planMonthlyCents,
    basisPoints: row.planBasisPoints,
  };
}

/** The plan and numbers this shop is on now (ADR 20261108-configured-pricing). */
export function shopPricing(row: ShopSubscriptionRow | null, config: PricingConfig): PlanTerms {
  return effectivePricing({
    stored: storedPricing(row),
    config,
    hasLiveSubscription: holdsLiveSubscription(row),
  });
}

/**
 * The numbers a subscription was sold, whatever its status now: what a
 * subscription that ended inside a month is billed that month at.
 */
export function soldPricing(row: ShopSubscriptionRow | null, config: PricingConfig): PlanTerms {
  return effectivePricing({
    stored: storedPricing(row),
    config,
    hasLiveSubscription: true,
  });
}

/**
 * Snapshot the numbers Checkout is about to sell (grandfathering): the plan
 * and its fee and rate, so a later change to the `PRICING_*` environment never
 * moves what a subscriber pays. A stored plan keeps its source.
 */
export async function snapshotShopPricing(
  db: AppDb,
  shopId: string,
  terms: PlanTerms,
): Promise<void> {
  const now = nowDate();
  await db
    .insert(shopSubscriptions)
    .values({
      shopId,
      pricingPlan: terms.plan,
      pricingPlanSource: "assigned",
      planMonthlyCents: terms.monthlyCents,
      planBasisPoints: terms.basisPoints,
      pricingPlanSetAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: shopSubscriptions.shopId,
      set: {
        pricingPlan: terms.plan,
        pricingPlanSource: sql`coalesce(${shopSubscriptions.pricingPlanSource}, 'assigned')`,
        planMonthlyCents: terms.monthlyCents,
        planBasisPoints: terms.basisPoints,
        pricingPlanSetAt: now,
        updatedAt: now,
      },
    });
}

export type SetPricingPlanOutcome =
  | { status: "set"; terms: PlanTerms }
  | { status: "no_such_shop" }
  | { status: "demo_shop" }
  | { status: "live_subscription"; current: PlanTerms }
  | { status: "checkout_open" };

/**
 * Refused when a live subscription's plan or fee would move, since Stripe bills what it sold (a
 * percent rate may change). Refused too while an open Checkout session may still complete.
 */
export async function setShopPricingPlan(
  db: AppDb,
  input: {
    shopSlug: string;
    plan: PricingPlan | null;
    monthlyCents: number | null;
    basisPoints: number | null;
  },
  config: PricingConfig,
  options: {
    settleCheckout?: (
      sessionId: string,
    ) => Promise<{ status: "ok"; value: "cleared" | "completed" } | { status: "failed" }>;
  } = {},
): Promise<SetPricingPlanOutcome> {
  const [shop] = await db
    .select({ id: shops.id, isDemo: shops.isDemo })
    .from(shops)
    .where(eq(shops.slug, input.shopSlug))
    .limit(1);
  if (!shop) return { status: "no_such_shop" };
  if (shop.isDemo) return { status: "demo_shop" };
  const row = await getShopSubscription(db, shop.id);
  const live = holdsLiveSubscription(row);
  const current = shopPricing(row, config);
  const openSession = !live ? (row?.stripeCheckoutSessionId ?? null) : null;
  if (openSession) {
    const settled = options.settleCheckout ? await options.settleCheckout(openSession) : null;
    if (settled?.status !== "ok" || settled.value !== "cleared") {
      return { status: "checkout_open" };
    }
  }

  let next: {
    pricingPlan: PricingPlan | null;
    pricingPlanSource: PricingPlanSource | null;
    planMonthlyCents: number | null;
    planBasisPoints: number | null;
  };
  if (input.plan === null) {
    const assigned = live ? (row?.pricingPlan ?? null) : configuredPricing(config).plan;
    next = {
      pricingPlan: assigned,
      pricingPlanSource: assigned ? "assigned" : null,
      // A live subscription keeps the numbers it was sold.
      planMonthlyCents: live ? (row?.planMonthlyCents ?? null) : null,
      planBasisPoints: live ? (row?.planBasisPoints ?? null) : null,
    };
  } else {
    const base = termsFor(input.plan, config);
    next = {
      pricingPlan: input.plan,
      pricingPlanSource: "override",
      planMonthlyCents: input.monthlyCents ?? base.monthlyCents,
      planBasisPoints:
        input.plan === "percent_of_volume" ? (input.basisPoints ?? base.basisPoints) : 0,
    };
  }

  const after = effectivePricing({
    stored: {
      plan: next.pricingPlan,
      source: next.pricingPlanSource,
      monthlyCents: next.planMonthlyCents,
      basisPoints: next.planBasisPoints,
    },
    config,
    hasLiveSubscription: live,
  });
  if (live && (after.plan !== current.plan || after.monthlyCents !== current.monthlyCents)) {
    return { status: "live_subscription", current };
  }

  const now = nowDate();
  const values = {
    ...next,
    // The session just expired at Stripe can start nothing now.
    ...(openSession ? { stripeCheckoutSessionId: null } : {}),
    pricingPlanSetAt: now,
    updatedAt: now,
  };
  await db
    .insert(shopSubscriptions)
    .values({ shopId: shop.id, ...values, createdAt: now })
    .onConflictDoUpdate({ target: shopSubscriptions.shopId, set: values });
  return { status: "set", terms: after };
}
