import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookings, notificationDeliveries, waiverRecords } from "@/db/schema";
import type {
  CourtesyDelivery,
  Notification,
  NotificationDelivery,
  NotificationProvider,
} from "@/lib/messages/notifications";
import {
  isOnceOnlyDeliveryKind,
  ONCE_ONLY_LIVE_PREDICATE,
} from "@/lib/messages/once-only-delivery-kinds";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import type { NotificationRetryPolicy } from "./queue";
import { sendNotification } from "./send";

/**
 * Notifications whose delivery is tracked per booking. Waitlist invites are not
 * here: they have no booking, so their record is the entry's `invitedAt` stamp,
 * not a `notification_deliveries` row.
 */
export type TrackedNotification = Extract<Notification, { bookingId: string }>;
type TrackedNotificationKind = TrackedNotification["kind"] | "waiver_request" | "seat_text";

type RecordNotificationDeliveryInput = {
  shopId: string;
  bookingId: string;
  kind: TrackedNotificationKind;
  /** The channel that carried it; a courtesy text names its own. Default `email`. */
  channel?: (typeof notificationDeliveries.$inferInsert)["channel"];
  delivery: NotificationDelivery | CourtesyDelivery;
};

export async function recordIndependentWaiverDelivery(
  db: DbExecutor,
  notification: Notification,
  delivery: NotificationDelivery,
  expectedPersonId?: string,
) {
  if (notification.kind !== "waiver_request" || notification.bookingId) return;
  await db
    .update(waiverRecords)
    .set({
      deliveryStatus:
        delivery.status === "sent"
          ? "sent"
          : delivery.status === "not_configured"
            ? "not_configured"
            : "failed",
      deliveryProviderMessageId: delivery.status === "sent" ? delivery.providerMessageId : null,
      deliveryProviderStatus: null,
      deliveryProviderStatusAt: null,
      deliveryError: delivery.status === "failed" ? (delivery.detail ?? null) : null,
    })
    .where(
      and(
        eq(waiverRecords.id, notification.waiverRecordId),
        eq(waiverRecords.shopId, notification.shopId),
        ...(expectedPersonId ? [eq(waiverRecords.personId, expectedPersonId)] : []),
      ),
    );
}

/**
 * Record one send about a booking (issue #2728): every send is its own
 * `notification_deliveries` row, except a once-only kind
 * (`ONCE_ONLY_DELIVERY_KINDS`), whose one row per booking a retry updates in
 * place. The booking check makes the persistence seam tenant-safe even when
 * invoked outside a route action.
 */
export async function recordNotificationDelivery(
  db: DbExecutor,
  input: RecordNotificationDeliveryInput,
) {
  const [booking] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
    .limit(1);
  if (!booking) return null;

  const row = {
    shopId: input.shopId,
    bookingId: booking.id,
    kind: input.kind,
    channel: input.channel ?? "email",
    status: input.delivery.status,
    providerMessageId: input.delivery.status === "sent" ? input.delivery.providerMessageId : null,
    // A fresh send starts a fresh provider story: the previous message's
    // bounce must not be shown against the replacement we just sent.
    providerStatus: null,
    providerStatusAt: null,
    providerDetail: null,
    sendHttpStatus: input.delivery.status === "failed" ? (input.delivery.httpStatus ?? null) : null,
    sendErrorCode: input.delivery.status === "failed" ? (input.delivery.errorCode ?? null) : null,
    sendError: input.delivery.status === "failed" ? (input.delivery.detail ?? null) : null,
    attemptedAt: nowDate(),
  };
  if (!isOnceOnlyDeliveryKind(input.kind)) {
    const [record] = await db.insert(notificationDeliveries).values(row).returning();
    return record ?? null;
  }
  const [record] = await db
    .insert(notificationDeliveries)
    .values(row)
    .onConflictDoUpdate({
      target: [
        notificationDeliveries.bookingId,
        notificationDeliveries.kind,
        notificationDeliveries.channel,
      ],
      targetWhere: sql.raw(ONCE_ONLY_LIVE_PREDICATE),
      set: row,
      // **A delivery that was sent is never downgraded** (issue #3705): the row
      // is the only proof the message reached the diver, and its provider
      // message id is what a later bounce or delivered webhook matches. A failed
      // or suppressed resend of a sent confirmation leaves it alone.
      setWhere: sql`excluded.status = 'sent' or ${notificationDeliveries.status} <> 'sent'`,
    })
    .returning();
  if (record) return record;
  // The guard skipped the update: the sent row stands. `null` still means "no
  // such booking", so hand back the row that kept the proof.
  const [kept] = await db
    .select()
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.bookingId, booking.id),
        eq(notificationDeliveries.kind, input.kind),
        eq(notificationDeliveries.channel, row.channel),
        isNull(notificationDeliveries.supersededAt),
      ),
    )
    .limit(1);
  return kept ?? null;
}

/**
 * Outbound email is best-effort, but its latest result is durable enough for
 * staff to notice an issue. A tracking write failure must not alter the
 * booking or waiver operation that triggered it.
 */
export async function sendAndRecordNotification(
  db: DbExecutor,
  input: Notification,
  options: {
    provider?: NotificationProvider;
    signal?: AbortSignal;
    retryPolicy?: NotificationRetryPolicy;
  } = {},
) {
  let delivery: NotificationDelivery;
  try {
    delivery = await sendNotification(db, input, options.provider, {
      signal: options.signal,
      retryPolicy: options.retryPolicy,
    });
  } catch {
    delivery = { status: "failed" };
  }

  if ("bookingId" in input && input.bookingId) {
    const tracked = input as TrackedNotification;
    try {
      await recordNotificationDelivery(db, {
        shopId: tracked.shopId,
        bookingId: tracked.bookingId,
        kind: tracked.kind,
        delivery,
      });
    } catch (error) {
      log("notification.delivery_status_record_failed", "error", {
        bookingId: input.bookingId,
        kind: input.kind,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }
  return delivery;
}
