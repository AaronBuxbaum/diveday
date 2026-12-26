import { and, asc, eq, isNull, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { findCourtesyEmailRecipientByAddress } from "@/db/messages/courtesy-email";
import { leaseFree, leaseLapsed, notificationQueueLease } from "@/db/platform/lease";
import { unshownOrder } from "@/db/platform/query-helpers";
import { rearmFailedFlySafeCorrection } from "@/db/safety/fly-safe-queued";
import {
  fareCheckouts,
  includingRemoved,
  interests,
  notificationSendQueue,
  peopleWithRemoved,
  shops,
} from "@/db/schema";
import { shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import { type Notification, notificationKindPolicy } from "@/lib/messages/notifications";
import { isWithinSendWindow } from "@/lib/messages/send-window";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { drainableStatus } from "./drainable";
import { type ClaimedRetry, HANDLES_DROPPED, LOCK_GRACE_MS, settleClaimedRetry } from "./queue";

/** Recover a correction from its tenant-scoped queue key when its sealed payload is lost. */
export async function rearmLostFlySafePayload(
  db: AppDb,
  shopId: string,
  key: string,
): Promise<void> {
  const [, bookingId, correctionId] =
    /^fly-safe-correction\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
      key,
    ) ?? [];
  if (bookingId && correctionId)
    await rearmFailedFlySafeCorrection(db, { shopId, bookingId, correctionId });
}

export type NotificationRetrySummary = {
  scanned: number;
  sent: number;
  queued: number;
  failed: number;
  /** The held sends this pass released, counted apart from the retries. */
  held: { sent: number; failed: number };
};

/**
 * Whether a queued courtesy message's recipient has opted out of courtesy
 * email since it was first sent.
 *
 * Every courtesy kind checks `people.courtesyEmailOptOutAt` before its first
 * send, and only then. A send that failed retryably sits in the queue for up to
 * a day, and a diver who unsubscribes through another email meanwhile must not
 * receive this one when the drain retries it. So the drain asks again here, for
 * the courtesy kinds and nothing else: service mail (confirmations, waivers,
 * password resets) is never governed by the opt-out.
 *
 * The person is resolved the way each kind's own sender resolved them: through
 * the interest or the booking the payload names, and for
 * a checkout reminder through the address, which is the only handle a party
 * checkout has (`findCourtesyEmailRecipientByAddress`). Each lookup is scoped to
 * the payload's shop.
 */
/** The last-minute-list interest a commercial offer's departure row was copied from. */
const offerListInterest = alias(interests, "offer_list_interest");

export async function courtesyRecipientOptedOut(
  db: AppDb,
  notification: Notification,
): Promise<boolean> {
  const { optOut } = notificationKindPolicy(notification);
  if (!optOut) return false;
  if ("email" in optOut) {
    const recipient = await findCourtesyEmailRecipientByAddress(db, {
      shopId: optOut.shopId,
      email: optOut.email,
    });
    return recipient?.optedOut ?? false;
  }
  // The commercial offer only: a service offer is the reply to a diver's own
  // request and is never governed by the opt-out.
  //
  // An offer the last-minute list made possible is also stopped by leaving
  // that list (MAJOR 1): its mail carried the
  // list's link, and a click on it after this was queued must still hold.
  const [row] = await db
    .select({
      at: peopleWithRemoved.courtesyEmailOptOutAt,
      listLeftAt: offerListInterest.closedAt,
    })
    .from(interests)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, interests.personId))
    .leftJoin(
      offerListInterest,
      and(
        eq(offerListInterest.id, interests.parentInterestId),
        eq(offerListInterest.shopId, interests.shopId),
        eq(offerListInterest.scope, "anytime"),
      ),
    )
    .where(and(eq(interests.id, optOut.interestId), eq(interests.shopId, optOut.shopId)))
    .limit(1);
  return Boolean(row?.at ?? row?.listLeftAt);
}

/**
 * **Whether a Features switch turned off since this was queued now refuses it**.
 * The first send asked the switch; a retry asks
 * again, as it asks the opt-out:
 *
 * - a seat offer the wait list or a past-diver suggestion sent (`governedBy`)
 *   while that switch is off. A staffer's own offer carries no `governedBy`
 *   and always goes;
 * - a week-out reminder with nothing on it (`open` 0, no medical review), the
 *   plain hello, while the week-out reminder is off. One that still lists
 *   something to finish goes either way, as its first send would.
 */
export async function switchedOffSinceQueued(
  db: AppDb,
  notification: Notification,
): Promise<"switched_off" | "checkout_closed" | null> {
  const { recheck } = notificationKindPolicy(notification);
  if (!recheck) return null;
  if ("feature" in recheck) {
    return recheck.feature && !(await shopHasFeatureOn(db, recheck.shopId, recheck.feature))
      ? "switched_off"
      : null;
  }
  // "Finish paying" is only true while the checkout is still open: a diver who
  // paid, or whose session expired, while the first send waited in the queue
  // is not nudged. A switch turned off since is refused like every other.
  const [checkout] = await db
    .select({ status: fareCheckouts.status })
    .from(fareCheckouts)
    .where(and(eq(fareCheckouts.id, recheck.checkoutId), eq(fareCheckouts.shopId, recheck.shopId)))
    .limit(1);
  if (checkout?.status !== "pending") return "checkout_closed";
  return (await shopHasFeatureOn(db, recheck.shopId, "checkoutRecovery")) ? null : "switched_off";
}

export async function outsideShopDaytime(
  db: AppDb,
  shopId: string,
  notification: Notification,
  now: Date,
): Promise<boolean> {
  if (!notificationKindPolicy(notification).daytimeOnly) return false;
  const rows = await db
    .select({ timezone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, shopId));
  return !isWithinSendWindow(now, firstRow(rows, "the shop of a queued message").timezone);
}

/** Drain durable transient failures; safe for overlapping cron invocations. */
export async function requeueExpiredNotificationClaims(db: AppDb, now: Date): Promise<void> {
  await db
    .update(notificationSendQueue)
    .set({ status: "queued", updatedAt: nowDate() })
    .where(
      and(
        eq(notificationSendQueue.status, "processing"),
        leaseLapsed(notificationQueueLease, new Date(now.getTime() - LOCK_GRACE_MS)),
        // A held send is never handed back: it may have reached some of its
        // divers before it died (`src/db/messages/held-sends.ts`, at most once).
        isNull(notificationSendQueue.intent),
      ),
    );
}

export async function dueNotificationRetries(db: AppDb, now: Date, limit: number) {
  return db
    .select()
    .from(notificationSendQueue)
    .where(
      and(
        drainableStatus(),
        // Held sends have their own arm (`drainHeldQueueRows`), above the key.
        isNull(notificationSendQueue.intent),
        lte(notificationSendQueue.nextAttemptAt, now),
        leaseFree(notificationQueueLease, now),
      ),
    )
    .orderBy(
      ...unshownOrder(asc(notificationSendQueue.nextAttemptAt), asc(notificationSendQueue.id)),
    )
    .limit(limit);
}

export function terminalizeStaleRetry(db: AppDb, claimed: ClaimedRetry): Promise<boolean> {
  return settleClaimedRetry(db, claimed, {
    status: "failed",
    payloadSealed: null,
    ...HANDLES_DROPPED,
    httpStatus: null,
    errorCode: "stale_recipient",
    lastError: null,
  });
}
