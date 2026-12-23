import { and, eq, getViewSelectedFields, isNull } from "drizzle-orm";
import {
  withErasureCoordinatedBookingSend,
  withErasureCoordinatedPersonSend,
} from "@/db/boarding/erasure-coordinated-send";
import type { AppDb } from "@/db/client";
import { notificationHeldBeforeSend } from "@/db/messages/send-holds";
import { queuedFlySafeCorrectionState } from "@/db/safety/fly-safe-queued";
import { notificationSendQueue, shops, trips, waiverRecords } from "@/db/schema";
import {
  type Notification,
  type NotificationDelivery,
  type NotificationProvider,
  type NotificationSender,
  notificationKindPolicy,
  notificationProviderSignal,
  notificationTripTitle,
  notify,
} from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { nextDailyTickAtOrAfter } from "@/lib/time/cron-schedule";
import { meetingPointForMessage, meetingPointOfRows } from "@/lib/trips/meeting-point";
import { hasSailed } from "@/lib/trips/trips";
import {
  recordIndependentWaiverDelivery,
  recordNotificationDelivery,
  type TrackedNotification,
} from "./delivery";
import { rearmLostFlySafePayload } from "./drain-checks";
import { UNREADABLE_RETRY_MAX_ATTEMPTS } from "./drainable";
import {
  logSendAbandoned,
  RETRY_QUEUE_MAX_ATTEMPTS,
  retryDueAt,
  sendAttemptsOf,
  thrownErrorDetail,
} from "./queue";
import { withShopSender } from "./send";

export async function dispatchQueuedRetry(
  db: AppDb,
  {
    claimed,
    notification,
    provider,
    senders,
    now,
  }: {
    claimed: typeof notificationSendQueue.$inferSelect;
    notification: Notification;
    provider: NotificationProvider;
    senders: Map<string, NotificationSender | undefined>;
    now: Date;
  },
): Promise<{
  delivery: NotificationDelivery;
  suppressed: boolean;
  trackingSuppressed: boolean;
  trackingRecorded: boolean;
}> {
  let delivery: NotificationDelivery;
  let suppressed = false;
  let trackingRecorded = false;
  try {
    const held = await notificationHeldBeforeSend(db, notification);
    if (held) {
      delivery = held;
    } else if (claimed.bookingId) {
      const fenced = await withErasureCoordinatedBookingSend<NotificationDelivery>(
        db,
        {
          shopId: claimed.shopId,
          bookingId: claimed.bookingId,
          expectedPersonId: claimed.recipientPersonId as string,
          expectedTripId: claimed.recipientTripId as string,
          tripRevisionFence: notification.kind === "trip_rescheduled",
          shopMaterialFence: notification.kind === "trip_rescheduled",
          expectedEmail:
            "to" in notification && notification.kind !== "fly_safe_correction"
              ? notification.to
              : undefined,
        },
        async (tx) => {
          if (
            notification.kind === "booking_handoff" &&
            notification.expiresAt.getTime() <= nowDate().getTime()
          ) {
            return { status: "failed", retryable: false, errorCode: "expired_handoff" };
          }
          // A message about the run-up that waited for a retry is moot once the
          // boat has left: "see you Saturday" on Sunday is noise (notifications-02).
          if (notificationKindPolicy(notification).onlyBeforeDeparture) {
            const tripId = claimed.recipientTripId;
            const [current] = tripId
              ? await tx
                  .select({ startsAt: trips.startsAt })
                  .from(trips)
                  .where(and(eq(trips.id, tripId), eq(trips.shopId, claimed.shopId)))
                  .limit(1)
              : [];
            if (current && hasSailed(current.startsAt, now)) {
              return { status: "failed", retryable: false, errorCode: "departed" };
            }
          }
          if (notification.kind === "trip_rescheduled") {
            const tripId = claimed.recipientTripId;
            const [current] = tripId
              ? await tx
                  .select({
                    trip: getViewSelectedFields(trips),
                    shop: shops,
                  })
                  .from(trips)
                  .innerJoin(shops, eq(shops.id, trips.shopId))
                  .where(and(eq(trips.id, tripId), eq(trips.shopId, claimed.shopId)))
                  .limit(1)
              : [];
            const currentMeetingPoint = current
              ? meetingPointForMessage(meetingPointOfRows(current.shop, current.trip))
              : null;
            if (
              !current ||
              current.trip.revision !== notification.revision ||
              current.trip.startsAt.getTime() !== notification.startsAt.getTime() ||
              current.trip.endsAt.getTime() !== notification.endsAt.getTime() ||
              notificationTripTitle(current.trip.title) !== notification.tripTitle ||
              current.shop.name !== notification.shopName ||
              current.shop.timezone !== notification.timezone ||
              (current.trip.courseId
                ? notification.dockCallMinutes !== undefined
                : current.shop.dockCallMinutes !== notification.dockCallMinutes) ||
              !notification.meetingPointSnapshot ||
              JSON.stringify(currentMeetingPoint) !==
                JSON.stringify(notification.meetingPointSnapshot)
            ) {
              return {
                status: "failed",
                retryable: false,
                errorCode: "stale_reschedule",
              };
            }
          }
          // A hold notice that waited for a retry goes out only while it is
          // still true: the hold is still on and the departure is live, not
          // moved and not sailed. A late "your trip is on hold" after the crew
          // called it a go is worse than none.
          if (notification.kind === "trip_conditions_hold") {
            const tripId = claimed.recipientTripId;
            const [current] = tripId
              ? await tx
                  .select({ conditionsHold: trips.conditionsHold, startsAt: trips.startsAt })
                  .from(trips)
                  .where(and(eq(trips.id, tripId), eq(trips.shopId, claimed.shopId)))
                  .limit(1)
              : [];
            if (
              !current?.conditionsHold ||
              current.startsAt.getTime() !== notification.startsAt.getTime() ||
              hasSailed(current.startsAt, nowDate())
            ) {
              return { status: "failed", retryable: false, errorCode: "stale_hold" };
            }
          }
          if (notification.kind === "fly_safe_correction") {
            const correctionState = await queuedFlySafeCorrectionState(tx, notification);
            if (correctionState === "stale") {
              return { status: "failed", retryable: false, errorCode: "stale_correction" };
            }
            if (correctionState === "unavailable") {
              return {
                status: "failed",
                retryable: true,
                errorCode: "recipient_snapshot_unavailable",
              };
            }
          }
          return notify(await withShopSender(tx, notification, senders), provider, {
            signal: notificationProviderSignal(),
          });
        },
      );
      suppressed = fenced === null;
      delivery = fenced ?? { status: "failed", retryable: false, errorCode: "stale_recipient" };
    } else if (
      (notification.kind === "waiver_request" && !notification.bookingId) ||
      notification.kind === "guardian_release_copy"
    ) {
      const expectedPersonId = claimed.recipientPersonId;
      const fenced = expectedPersonId
        ? await withErasureCoordinatedPersonSend(
            db,
            {
              shopId: claimed.shopId,
              personId: expectedPersonId,
              ...(notification.kind === "waiver_request" ? { expectedEmail: notification.to } : {}),
            },
            async (tx) => {
              const [record] = await tx
                .select({
                  personId: waiverRecords.personId,
                  guardianEmail: waiverRecords.guardianEmail,
                  guardianSignedAt: waiverRecords.guardianSignedAt,
                  signedAt: waiverRecords.signedAt,
                })
                .from(waiverRecords)
                .where(
                  and(
                    eq(waiverRecords.id, notification.waiverRecordId),
                    eq(waiverRecords.shopId, claimed.shopId),
                    ...(notification.kind === "waiver_request"
                      ? [isNull(waiverRecords.bookingId)]
                      : []),
                    eq(waiverRecords.personId, expectedPersonId),
                  ),
                )
                .limit(1);
              if (
                !record ||
                (notification.kind === "guardian_release_copy" &&
                  (record.guardianEmail !== notification.to ||
                    !record.guardianSignedAt ||
                    !record.signedAt))
              )
                return {
                  status: "failed" as const,
                  retryable: false,
                  errorCode: "stale_recipient",
                };
              const result = await notify(
                await withShopSender(tx, notification, senders),
                provider,
                { signal: notificationProviderSignal() },
              );
              if (notification.kind === "waiver_request") {
                await recordIndependentWaiverDelivery(tx, notification, result, expectedPersonId);
                trackingRecorded = true;
              }
              return result;
            },
          )
        : null;
      suppressed = fenced === null;
      delivery = fenced ?? { status: "failed", retryable: false, errorCode: "stale_recipient" };
    } else {
      delivery = await notify(await withShopSender(db, notification, senders), provider);
    }
  } catch (error) {
    delivery = {
      status: "failed",
      retryable: true,
      errorCode: "worker_error",
      detail: thrownErrorDetail(error),
    };
  }
  if (suppressed) return { delivery, suppressed, trackingSuppressed: false, trackingRecorded };

  const tracked = "bookingId" in notification ? (notification as TrackedNotification) : null;
  if (!tracked) return { delivery, suppressed, trackingSuppressed: false, trackingRecorded };
  try {
    const recorded = await withErasureCoordinatedBookingSend(
      db,
      {
        shopId: claimed.shopId,
        bookingId: claimed.bookingId as string,
        expectedPersonId: claimed.recipientPersonId as string,
        expectedTripId: claimed.recipientTripId as string,
        expectedEmail:
          "to" in notification && notification.kind !== "fly_safe_correction"
            ? notification.to
            : undefined,
      },
      (tx) =>
        recordNotificationDelivery(tx, {
          shopId: tracked.shopId,
          bookingId: tracked.bookingId,
          kind: tracked.kind,
          delivery,
        }),
    );
    return { delivery, suppressed, trackingSuppressed: recorded === null, trackingRecorded };
  } catch (error) {
    log("notification.retry_status_record_failed", "error", {
      bookingId: tracked.bookingId,
      kind: tracked.kind,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return { delivery, suppressed, trackingSuppressed: false, trackingRecorded };
  }
}

/** Record an independent waiver retry only while its durable subject is live. */
export async function settleIndependentWaiverRetry(
  db: AppDb,
  claimed: typeof notificationSendQueue.$inferSelect,
  notification: Extract<Notification, { kind: "waiver_request" }>,
  delivery: NotificationDelivery,
  trackingRecorded: boolean,
): Promise<"sent" | "queued" | "failed" | null> {
  const personId = claimed.recipientPersonId;
  if (!personId) return null;
  return withErasureCoordinatedPersonSend(
    db,
    { shopId: claimed.shopId, personId, expectedEmail: notification.to },
    async (tx) => {
      if (!trackingRecorded) {
        await recordIndependentWaiverDelivery(tx, notification, delivery, personId);
      }
      if (delivery.status === "sent") {
        await tx
          .update(notificationSendQueue)
          .set({
            status: "sent",
            payloadSealed: null,
            recipientEmail: null,
            subjectEmail: null,
            subjectPhone: null,
            bookingId: null,
            recipientPersonId: null,
            recipientTripId: null,
            lockedUntil: null,
            providerMessageId: delivery.providerMessageId,
            httpStatus: null,
            errorCode: null,
            lastError: null,
            updatedAt: nowDate(),
          })
          .where(eq(notificationSendQueue.id, claimed.id));
        return "sent";
      }
      if (
        delivery.status === "failed" &&
        delivery.retryable &&
        sendAttemptsOf(claimed) < RETRY_QUEUE_MAX_ATTEMPTS
      ) {
        await tx
          .update(notificationSendQueue)
          .set({
            status: "queued",
            lockedUntil: null,
            nextAttemptAt: retryDueAt(delivery),
            httpStatus: delivery.httpStatus ?? null,
            errorCode: delivery.errorCode ?? null,
            lastError: delivery.detail ?? null,
            updatedAt: nowDate(),
          })
          .where(eq(notificationSendQueue.id, claimed.id));
        return "queued";
      }
      await tx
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
          httpStatus: delivery.status === "failed" ? (delivery.httpStatus ?? null) : null,
          errorCode: delivery.status === "failed" ? (delivery.errorCode ?? null) : null,
          lastError: delivery.status === "failed" ? (delivery.detail ?? null) : null,
          updatedAt: nowDate(),
        })
        .where(eq(notificationSendQueue.id, claimed.id));
      return "failed";
    },
  );
}

export async function parkUnreadableQueuedPayload(
  db: AppDb,
  claimed: typeof notificationSendQueue.$inferSelect,
): Promise<void> {
  const recoveryAttempts = claimed.recoveryAttempts + 1;
  const parkIsFinal = recoveryAttempts >= UNREADABLE_RETRY_MAX_ATTEMPTS;
  if (parkIsFinal) await rearmLostFlySafePayload(db, claimed.shopId, claimed.idempotencyKey);
  await db
    .update(notificationSendQueue)
    .set({
      status: "failed",
      lockedUntil: null,
      nextAttemptAt: nextDailyTickAtOrAfter(nowDate()),
      errorCode: "sealed_payload_unreadable",
      lastError: null,
      recoveryAttempts,
      ...(parkIsFinal
        ? {
            payloadSealed: null,
            recipientEmail: null,
            subjectEmail: null,
            subjectPhone: null,
            bookingId: null,
            recipientPersonId: null,
            recipientTripId: null,
          }
        : {}),
      updatedAt: nowDate(),
    })
    .where(eq(notificationSendQueue.id, claimed.id));
  if (parkIsFinal) {
    logSendAbandoned({
      reason: "payload_unreadable",
      shopId: claimed.shopId,
      attempts: claimed.attempts,
    });
  } else {
    log("notification.queue_payload_unreadable", "error", {
      shopId: claimed.shopId,
      recoveryAttempts,
      recoveryAttemptsLeft: UNREADABLE_RETRY_MAX_ATTEMPTS - recoveryAttempts,
    });
  }
}
