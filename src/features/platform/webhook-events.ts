import { and, eq, gt, isNotNull, isNull, ne } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { violatesUniqueIndex } from "@/db/platform/query-helpers";
import { stripeWebhookEvents } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";

export type ClaimStripeWebhookEventInput = {
  id: string;
  type: string;
  /** Null for platform-only events. */
  account: string | null;
  /** Stripe's creation time, not receipt. */
  occurredAt: Date;
};

/**
 * Claims an event by Stripe's id so a redelivery is handled at most once, besides each handler's own idempotency (ADR 20260719-stripe-connect-orders).
 * `true`: unseen, or its earlier delivery failed and released. `false`: a replay of a claimed event; answer success and do nothing.
 * An upsert whose `DO UPDATE` fires only with no live claim; concurrent deliveries serialize on the row. The unique-violation catch stays (CR-008). `occurredAt` is never rewritten: `hasNewerAccountUpdate` reads it.
 */
export async function claimStripeWebhookEvent(
  db: DbExecutor,
  input: ClaimStripeWebhookEventInput,
): Promise<boolean> {
  const now = nowDate();
  try {
    const [row] = await db
      .insert(stripeWebhookEvents)
      .values({
        id: input.id,
        type: input.type,
        account: input.account,
        occurredAt: input.occurredAt,
        receivedAt: now,
        claimedAt: now,
      })
      .onConflictDoUpdate({
        target: stripeWebhookEvents.id,
        set: { claimedAt: now, receivedAt: now },
        setWhere: isNull(stripeWebhookEvents.claimedAt),
      })
      .returning({ id: stripeWebhookEvents.id });
    return !!row;
  } catch (error) {
    if (violatesUniqueIndex(error, "stripe_webhook_events_pkey")) return false;
    throw error;
  }
}

/**
 * Give a claim back on the failure path only, so Stripe's redelivery is handled instead of acknowledged unhandled (PAY-M1).
 * Nulls `claimed_at` and keeps the row: `occurred_at` is the evidence an older `account.updated` must not override (deleting it let a stale `charges_enabled: true` re-enable payments).
 * A handled event keeps its claim forever (`webhook-events.test.ts`). `false` means nothing to release.
 */
export async function releaseStripeWebhookEventClaim(
  db: DbExecutor,
  eventId: string,
): Promise<boolean> {
  const [row] = await db
    .update(stripeWebhookEvents)
    .set({ claimedAt: null })
    .where(and(eq(stripeWebhookEvents.id, eventId), isNotNull(stripeWebhookEvents.claimedAt)))
    .returning({ id: stripeWebhookEvents.id });
  return !!row;
}

/**
 * A newer `account.updated` by Stripe's `created`, not arrival order, already delivered for this account. Excludes `eventId` itself.
 * Blind to `claimed_at`: a failed newer event still proves something newer happened.
 * `account` is the event body's id (`claimAccountId` in the Stripe route); keying on `event.account` alone would silently degrade this to last-write-wins.
 */
export async function hasNewerAccountUpdate(
  db: DbExecutor,
  account: string,
  eventId: string,
  occurredAt: Date,
): Promise<boolean> {
  const [newer] = await db
    .select({ id: stripeWebhookEvents.id })
    .from(stripeWebhookEvents)
    .where(
      and(
        eq(stripeWebhookEvents.type, "account.updated"),
        eq(stripeWebhookEvents.account, account),
        ne(stripeWebhookEvents.id, eventId),
        gt(stripeWebhookEvents.occurredAt, occurredAt),
      ),
    )
    .limit(1);
  return !!newer;
}
