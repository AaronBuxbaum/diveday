import { and, asc, eq, isNull, lt, lte, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { findCourtesyEmailRecipientByAddress } from "@/db/messages/courtesy-email";
import { rearmFailedFlySafeCorrection } from "@/db/safety/fly-safe-correction";
import {
  fareCheckouts,
  includingRemoved,
  interests,
  notificationSendQueue,
  peopleWithRemoved,
} from "@/db/schema";
import { shopHasFeatureOn } from "@/db/shop-setup/shop-switches";
import { type Notification, notificationSchema, reviveDates } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { LOCK_GRACE_MS, UNREADABLE_RETRY_MAX_ATTEMPTS } from "./queue";

export function reviveQueuedNotification(payload: Notification): Notification {
  return reviveDates(notificationSchema, payload) as Notification;
}

/** Recover a correction from its tenant-scoped queue key when its sealed payload is lost. */
export async function rearmLostFlySafePayload(
  db: AppDb,
  shopId: string,
  key: string,
): Promise<void> {
  const match =
    /^fly-safe-correction\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
      key,
    );
  if (match)
    await rearmFailedFlySafeCorrection(db, { shopId, bookingId: match[1], correctionId: match[2] });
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
 * The rows a pass is allowed to claim.
 *
 * `queued` is the ordinary arm. The second: a row
 * parked as `sealed_payload_unreadable` is *waiting for a restored key*, not
 * finished, and until this predicate existed nothing anywhere moved it back.
 * The payload and handles that branch keeps sat there with no path back, and
 * its written promise — "a restored key can still drain it" —
 * was true of no code path in this file.
 *
 * One error code and nothing else, because every other `failed` row has
 * already dropped its payload: re-offering one would claim a row the
 * `missing_payload` branch immediately re-fails, which is churn dressed as
 * recovery.
 *
 * **The bound is on `recovery_attempts`, not on `attempts`** — the passes this
 * arm has already spent looking for a key, rather than every pass that ever
 * claimed the row. It must not share one column with the transient bound.
 *
 * **The attempts bound is in the predicate, not in the loop**, for the reason
 * `retryPendingProcessorErasures` (src/features/records/processor-erasure.ts) writes down: a
 * parked row keeps a `next_attempt_at` and sits near the head of this
 * oldest-first, limited scan, so filtering after the LIMIT would let a handful
 * of permanently-dead rows crowd out every genuinely due one.
 */
export function drainableStatus() {
  return or(
    eq(notificationSendQueue.status, "queued"),
    and(
      eq(notificationSendQueue.status, "failed"),
      eq(notificationSendQueue.errorCode, "sealed_payload_unreadable"),
      lt(notificationSendQueue.recoveryAttempts, UNREADABLE_RETRY_MAX_ATTEMPTS),
    ),
  );
}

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
  switch (notification.kind) {
    // The commercial offer only: a service offer is the reply to a diver's own
    // request and is never governed by the opt-out.
    //
    // An offer the last-minute list made possible is also stopped by leaving
    // that list (MAJOR 1): its mail carried the
    // list's link, and a click on it after this was queued must still hold.
    case "seat_offer_commercial": {
      const [row] = await db
        .select({
          at: peopleWithRemoved.courtesyEmailOptOutAt,
          listLeftAt: offerListInterest.closedAt,
        })
        .from(interests)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          eq(peopleWithRemoved.id, interests.personId),
        )
        .leftJoin(
          offerListInterest,
          and(
            eq(offerListInterest.id, interests.parentInterestId),
            eq(offerListInterest.shopId, interests.shopId),
            eq(offerListInterest.scope, "anytime"),
          ),
        )
        .where(
          and(eq(interests.id, notification.interestId), eq(interests.shopId, notification.shopId)),
        )
        .limit(1);
      return Boolean(row?.at ?? row?.listLeftAt);
    }
    case "checkout_recovery": {
      const recipient = await findCourtesyEmailRecipientByAddress(db, {
        shopId: notification.shopId,
        email: notification.to,
      });
      return recipient?.optedOut ?? false;
    }
    default:
      return false;
  }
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
  switch (notification.kind) {
    case "seat_offer":
    case "seat_offer_commercial":
      return notification.governedBy &&
        !(await shopHasFeatureOn(db, notification.shopId, notification.governedBy))
        ? "switched_off"
        : null;
    // "Finish paying" is only true while the checkout is still open: a diver who
    // paid, or whose session expired, while the first send waited in the queue
    // is not nudged. A switch turned off since is refused like every other.
    case "checkout_recovery": {
      const [checkout] = await db
        .select({ status: fareCheckouts.status })
        .from(fareCheckouts)
        .where(
          and(
            eq(fareCheckouts.id, notification.checkoutId),
            eq(fareCheckouts.shopId, notification.shopId),
          ),
        )
        .limit(1);
      if (checkout?.status !== "pending") return "checkout_closed";
      return (await shopHasFeatureOn(db, notification.shopId, "checkoutRecovery"))
        ? null
        : "switched_off";
    }
    default:
      return null;
  }
}

/** Drain durable transient failures; safe for overlapping cron invocations. */
export async function requeueExpiredNotificationClaims(db: AppDb, now: Date): Promise<void> {
  await db
    .update(notificationSendQueue)
    .set({ status: "queued", lockedUntil: null, updatedAt: nowDate() })
    .where(
      and(
        eq(notificationSendQueue.status, "processing"),
        lt(notificationSendQueue.lockedUntil, new Date(now.getTime() - LOCK_GRACE_MS)),
        // A held send is never handed back: it may have reached some of its
        // divers before it died (`src/db/messages/held-sends.ts`, at most once).
        isNull(notificationSendQueue.intent),
      ),
    );
}

export async function dueNotificationRetries(db: AppDb, now: Date, limit: number) {
  return (
    db
      .select()
      .from(notificationSendQueue)
      .where(
        and(
          drainableStatus(),
          // Held sends have their own arm (`drainHeldQueueRows`), above the key.
          isNull(notificationSendQueue.intent),
          lte(notificationSendQueue.nextAttemptAt, now),
          or(isNull(notificationSendQueue.lockedUntil), lt(notificationSendQueue.lockedUntil, now)),
        ),
      )
      // biome-ignore lint/plugin/timeIdOrder: a drain order, never shown to anyone.
      .orderBy(asc(notificationSendQueue.nextAttemptAt), asc(notificationSendQueue.id))
      .limit(limit)
  );
}

export async function terminalizeStaleRetry(db: AppDb, queueId: string): Promise<void> {
  await db
    .update(notificationSendQueue)
    .set({
      status: "failed",
      payloadSealed: null,
      recipientEmail: null,
      subjectEmail: null,
      subjectPhone: null,
      bookingId: null,
      recipientPersonId: null,
      recipientTripId: null,
      lockedUntil: null,
      httpStatus: null,
      errorCode: "stale_recipient",
      lastError: null,
      updatedAt: nowDate(),
    })
    .where(eq(notificationSendQueue.id, queueId));
}

/** Booking-scoped kinds a retry drops once the departure has sailed. */
export const SENT_ONLY_BEFORE_DEPARTURE: ReadonlySet<Notification["kind"]> = new Set<
  Notification["kind"]
>(["booking_confirmation", "booking_handoff", "waiver_request", "trip_going"]);
