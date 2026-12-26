import { and, eq, getViewSelectedFields, isNull } from "drizzle-orm";
import {
  withErasureCoordinatedBookingSend,
  withErasureCoordinatedPersonSend,
} from "@/db/boarding/erasure-coordinated-send";
import type { AppDb, DbExecutor } from "@/db/client";
import { notificationHeldBeforeSend } from "@/db/messages/send-holds";
import { queuedFlySafeCorrectionState } from "@/db/safety/fly-safe-queued";
import { shops, trips, waiverRecords } from "@/db/schema";
import {
  deliveryAsStored,
  type Notification,
  type NotificationDelivery,
  type NotificationProvider,
  type NotificationSender,
  notificationKindPolicy,
  notificationProviderSignal,
  notificationTripTitle,
  notify,
  type StoredDelivery,
} from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { nextShopTickAtOrAfter } from "@/lib/time/cron-schedule";
import { meetingPointForMessage, meetingPointOfRows } from "@/lib/trips/meeting-point";
import { hasSailed } from "@/lib/trips/trips";
import { recordIndependentWaiverDelivery, recordNotificationDelivery } from "./delivery";
import { rearmLostFlySafePayload } from "./drain-checks";
import { UNREADABLE_RETRY_MAX_ATTEMPTS } from "./drainable";
import {
  type ClaimedRetry,
  HANDLES_DROPPED,
  logSendAbandoned,
  RETRY_QUEUE_MAX_ATTEMPTS,
  retryDueAt,
  sendAttemptsOf,
  settleClaimedRetry,
  thrownErrorDetail,
} from "./queue";
import { withShopSender } from "./send";

type FailedDelivery = Extract<NotificationDelivery, { status: "failed" }>;

type RetrySend = {
  claimed: ClaimedRetry;
  notification: Notification;
  provider: NotificationProvider;
  senders: Map<string, NotificationSender | undefined>;
  now: Date;
};

async function rescheduleStillTrue(
  tx: DbExecutor,
  claimed: ClaimedRetry,
  notification: Extract<Notification, { kind: "trip_rescheduled" }>,
): Promise<boolean> {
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
  return !(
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
    JSON.stringify(currentMeetingPoint) !== JSON.stringify(notification.meetingPointSnapshot)
  );
}

async function staleSeatMessage(
  tx: DbExecutor,
  { claimed, notification, now }: Pick<RetrySend, "claimed" | "notification" | "now">,
): Promise<FailedDelivery | null> {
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
          .select({
            startsAt: trips.startsAt,
            status: trips.status,
            conditionsHold: trips.conditionsHold,
          })
          .from(trips)
          .where(and(eq(trips.id, tripId), eq(trips.shopId, claimed.shopId)))
          .limit(1)
      : [];
    if (current && hasSailed(current.startsAt, now)) {
      return { status: "failed", retryable: false, errorCode: "departed" };
    }
    const saysItSails = notification.kind === "trip_back_on" || notification.kind === "trip_going";
    const moved =
      "startsAt" in notification && current?.startsAt.getTime() !== notification.startsAt.getTime();
    if (current?.status !== "scheduled" || moved || (saysItSails && current.conditionsHold)) {
      return { status: "failed", retryable: false, errorCode: "stale_departure" };
    }
  }
  if (
    notification.kind === "trip_rescheduled" &&
    !(await rescheduleStillTrue(tx, claimed, notification))
  ) {
    return { status: "failed", retryable: false, errorCode: "stale_reschedule" };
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
  return null;
}

function sendToSeat(
  db: AppDb,
  bookingId: string,
  { claimed, notification, provider, senders, now }: RetrySend,
): Promise<NotificationDelivery | null> {
  return withErasureCoordinatedBookingSend<NotificationDelivery>(
    db,
    {
      shopId: claimed.shopId,
      bookingId,
      expectedPersonId: claimed.recipientPersonId,
      expectedTripId: claimed.recipientTripId,
      tripRevisionFence: notification.kind === "trip_rescheduled",
      shopMaterialFence: notification.kind === "trip_rescheduled",
      expectedEmail:
        "to" in notification && notification.kind !== "fly_safe_correction"
          ? notification.to
          : undefined,
    },
    async (tx) => {
      const stale = await staleSeatMessage(tx, { claimed, notification, now });
      if (stale) return stale;
      return notify(await withShopSender(tx, notification, senders), provider, {
        signal: notificationProviderSignal(),
      });
    },
  );
}

async function sendToPerson(
  db: AppDb,
  notification: Extract<Notification, { kind: "waiver_request" | "guardian_release_copy" }>,
  { claimed, provider, senders }: Pick<RetrySend, "claimed" | "provider" | "senders">,
  tracking: { recorded: boolean },
): Promise<NotificationDelivery | null> {
  const expectedPersonId = claimed.recipientPersonId;
  if (!expectedPersonId) return null;
  return withErasureCoordinatedPersonSend(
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
            ...(notification.kind === "waiver_request" ? [isNull(waiverRecords.bookingId)] : []),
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
      const result = await notify(await withShopSender(tx, notification, senders), provider, {
        signal: notificationProviderSignal(),
      });
      if (notification.kind === "waiver_request") {
        await recordIndependentWaiverDelivery(tx, notification, result, expectedPersonId);
        tracking.recorded = true;
      }
      return result;
    },
  );
}

export async function dispatchQueuedRetry(
  db: AppDb,
  { claimed, notification, provider, senders, now }: RetrySend,
): Promise<{
  delivery: StoredDelivery;
  suppressed: boolean;
  trackingSuppressed: boolean;
  trackingRecorded: boolean;
}> {
  let delivery: StoredDelivery;
  let suppressed = false;
  const tracking = { recorded: false };
  try {
    const held = await notificationHeldBeforeSend(db, notification);
    if (held) {
      delivery = deliveryAsStored(held);
    } else if (claimed.bookingId) {
      const fenced = await sendToSeat(db, claimed.bookingId, {
        claimed,
        notification,
        provider,
        senders,
        now,
      });
      suppressed = fenced === null;
      delivery = deliveryAsStored(
        fenced ?? { status: "failed", retryable: false, errorCode: "stale_recipient" },
      );
    } else if (
      (notification.kind === "waiver_request" && !notification.bookingId) ||
      notification.kind === "guardian_release_copy"
    ) {
      const fenced = await sendToPerson(db, notification, { claimed, provider, senders }, tracking);
      suppressed = fenced === null;
      delivery = deliveryAsStored(
        fenced ?? { status: "failed", retryable: false, errorCode: "stale_recipient" },
      );
    } else {
      delivery = deliveryAsStored(
        await notify(await withShopSender(db, notification, senders), provider, {
          signal: notificationProviderSignal(),
        }),
      );
    }
  } catch (error) {
    delivery = {
      status: "failed",
      retryable: true,
      errorCode: "worker_error",
      detail: thrownErrorDetail(error),
    };
  }
  if (suppressed)
    return { delivery, suppressed, trackingSuppressed: false, trackingRecorded: tracking.recorded };

  if (!("bookingId" in notification) || !notification.bookingId)
    return { delivery, suppressed, trackingSuppressed: false, trackingRecorded: tracking.recorded };
  if (!claimed.bookingId)
    return { delivery, suppressed, trackingSuppressed: true, trackingRecorded: tracking.recorded };
  const tracked = {
    shopId: notification.shopId,
    bookingId: notification.bookingId,
    kind: notification.kind,
  };
  try {
    const recorded = await withErasureCoordinatedBookingSend(
      db,
      {
        shopId: claimed.shopId,
        bookingId: claimed.bookingId,
        expectedPersonId: claimed.recipientPersonId,
        expectedTripId: claimed.recipientTripId,
        expectedEmail: "to" in notification ? notification.to : undefined,
      },
      (tx) =>
        recordNotificationDelivery(tx, {
          ...tracked,
          delivery,
        }),
    );
    return {
      delivery,
      suppressed,
      trackingSuppressed: recorded === null,
      trackingRecorded: tracking.recorded,
    };
  } catch (error) {
    log("notification.retry_status_record_failed", "error", {
      bookingId: tracked.bookingId,
      kind: tracked.kind,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return { delivery, suppressed, trackingSuppressed: false, trackingRecorded: tracking.recorded };
  }
}

/** Record an independent waiver retry only while its durable subject is live. */
export async function settleIndependentWaiverRetry(
  db: AppDb,
  claimed: ClaimedRetry,
  notification: Extract<Notification, { kind: "waiver_request" }>,
  delivery: StoredDelivery,
  trackingRecorded: boolean,
): Promise<"sent" | "queued" | "failed" | "superseded" | null> {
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
        const settled = await settleClaimedRetry(tx, claimed, {
          status: "sent",
          payloadSealed: null,
          ...HANDLES_DROPPED,
          providerMessageId: delivery.providerMessageId,
          httpStatus: null,
          errorCode: null,
          lastError: null,
        });
        return settled ? "sent" : "superseded";
      }
      if (
        delivery.status === "failed" &&
        delivery.retryable &&
        sendAttemptsOf(claimed) < RETRY_QUEUE_MAX_ATTEMPTS
      ) {
        const settled = await settleClaimedRetry(tx, claimed, {
          status: "queued",
          nextAttemptAt: retryDueAt(delivery),
          httpStatus: delivery.httpStatus ?? null,
          errorCode: delivery.errorCode ?? null,
          lastError: delivery.detail ?? null,
        });
        return settled ? "queued" : "superseded";
      }
      const settled = await settleClaimedRetry(tx, claimed, {
        status: "failed",
        payloadSealed: null,
        ...HANDLES_DROPPED,
        httpStatus: delivery.status === "failed" ? (delivery.httpStatus ?? null) : null,
        errorCode: delivery.status === "failed" ? (delivery.errorCode ?? null) : null,
        lastError: delivery.status === "failed" ? (delivery.detail ?? null) : null,
      });
      return settled ? "failed" : "superseded";
    },
  );
}

export async function parkUnreadableQueuedPayload(
  db: AppDb,
  claimed: ClaimedRetry,
): Promise<boolean> {
  const recoveryAttempts = claimed.recoveryAttempts + 1;
  const parkIsFinal = recoveryAttempts >= UNREADABLE_RETRY_MAX_ATTEMPTS;
  if (parkIsFinal) await rearmLostFlySafePayload(db, claimed.shopId, claimed.idempotencyKey);
  const settled = await settleClaimedRetry(db, claimed, {
    status: "failed",
    nextAttemptAt: nextShopTickAtOrAfter(nowDate()),
    errorCode: "sealed_payload_unreadable",
    lastError: null,
    recoveryAttempts,
    ...(parkIsFinal
      ? {
          payloadSealed: null,
          ...HANDLES_DROPPED,
        }
      : {}),
  });
  if (!settled) return false;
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
  return true;
}
