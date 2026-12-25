import { and, eq } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { flySafeCorrectionLease, leaseCleared } from "@/db/platform/lease";
import { bookings } from "@/db/schema";
import { seatIsHeld } from "@/lib/boarding/no-show";
import type { Notification, NotificationDelivery } from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import {
  type FlySafeExposure,
  openFlySafeExposures,
  sealFlySafeExposures,
} from "./fly-safe-exposures";
import { lockLiveFlySafeBooking } from "./fly-safe-queued";

/** The night-before email went out carrying the fly-safe line: remember what it said. */
export async function recordFlySafeTold(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    hours: number;
    recipientEmail?: string;
    recipientPersonId?: string;
    expectedTripId?: string;
    exposureId?: string;
    accepted?: boolean;
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const locked = await lockLiveFlySafeBooking(tx, input.shopId, input.bookingId);
    if (!locked) return false;
    const changedSubject =
      (!!input.recipientPersonId && input.recipientPersonId !== locked.personId) ||
      (!!input.expectedTripId && input.expectedTripId !== locked.tripId);
    if (changedSubject) {
      await tx
        .update(bookings)
        .set({
          flySafeRecipientSealed: null,
          flySafeRecipientUnknown: true,
          flySafeHoursTold: input.hours,
          flySafeCorrectedAt: null,
          flySafeCorrectionId: null,
          ...leaseCleared(flySafeCorrectionLease),
        })
        .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
      return false;
    }
    if (!input.recipientEmail) return false;
    const previous = locked.flySafeRecipientSealed
      ? openFlySafeExposures(locked.flySafeRecipientSealed, input.shopId, input.bookingId)
      : [];
    if (!previous) return false;
    const exposureId = input.exposureId ?? crypto.randomUUID();
    const existing = previous.find((prior) => prior.id === exposureId);
    if (existing) {
      if (input.accepted && !existing.accepted) {
        existing.accepted = true;
        const updated = sealFlySafeExposures(previous, input.shopId, input.bookingId);
        if (!updated) return false;
        await tx
          .update(bookings)
          .set({ flySafeRecipientSealed: updated })
          .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
      }
      return true;
    }
    const exposure: FlySafeExposure = {
      id: exposureId,
      email: input.recipientEmail,
      hours: input.hours,
      correctionId: null,
      corrected: false,
      accepted: input.accepted ?? true,
    };
    const sealed = sealFlySafeExposures([...previous, exposure], input.shopId, input.bookingId);
    if (!sealed) return false;
    await tx
      .update(bookings)
      .set({
        flySafeHoursTold: input.hours,
        flySafeRecipientSealed: sealed,
        flySafeRecipientUnknown:
          locked.flySafeRecipientUnknown ||
          (locked.flySafeHoursTold !== null && !locked.flySafeRecipientSealed),
        flySafeCorrectedAt: null,
        flySafeCorrectionId: null,
        flySafeCorrectionAttempts: 0,
        ...leaseCleared(flySafeCorrectionLease),
      })
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          eq(bookings.personId, locked.personId),
        ),
      );
    return true;
  });
}

/**
 * A sent figure or an ambiguous retryable provider failure may have reached
 * the diver. The latter is conservative exposure, not evidence of acceptance
 * or of a successfully persisted retry.
 */
export function deliveryCarriesFigure(delivery: NotificationDelivery): boolean {
  return (
    delivery.status === "sent" || (delivery.status === "failed" && delivery.retryable === true)
  );
}

/**
 * Record a sent or potentially accepted night-before figure, so a later
 * decompression change can correct it even when provider failure is ambiguous.
 */
export async function rememberFlySafeTold(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    notification: Notification;
    delivery: NotificationDelivery;
  },
): Promise<void> {
  const { notification } = input;
  if (!deliveryCarriesFigure(input.delivery) || notification.kind !== "trip_reminder_24h") return;
  if (notification.flySafeHours === undefined) return;
  await recordFlySafeTold(db, {
    shopId: input.shopId,
    bookingId: input.bookingId,
    hours: notification.flySafeHours,
    recipientEmail: notification.personId ? notification.to : undefined,
    recipientPersonId: notification.personId,
    expectedTripId: notification.tripId,
    exposureId: notification.flySafeExposureId,
    accepted: input.delivery.status === "sent",
  });
}

/** Persist a possible exposure before crossing the provider boundary. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function prepareFlySafeExposure(
  db: AppDb,
  notification: Notification,
): Promise<Notification> {
  if (notification.kind !== "trip_reminder_24h" || notification.flySafeHours === undefined)
    return notification;
  const id = notification.flySafeExposureId ?? crypto.randomUUID();
  const candidate = { ...notification, flySafeExposureId: id };
  try {
    if (
      candidate.personId &&
      (await recordFlySafeTold(db, {
        shopId: candidate.shopId,
        bookingId: candidate.bookingId,
        hours: notification.flySafeHours,
        recipientEmail: candidate.to,
        recipientPersonId: candidate.personId,
        expectedTripId: candidate.tripId,
        exposureId: id,
        accepted: false,
      }))
    )
      return candidate;
  } catch (error) {
    log("reminder.fly_safe_exposure_record_failed", "error", {
      shopId: candidate.shopId,
      bookingId: candidate.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
  const { flySafeHours: _hours, ...withoutHours } = candidate;
  return { ...withoutHours, flySafeAskCrew: true };
}

/** Remove a pre-send reservation when the provider definitively refused it. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function discardRefusedFlySafeExposure(
  db: AppDb,
  notification: Notification,
): Promise<void> {
  if (notification.kind !== "trip_reminder_24h" || !notification.flySafeExposureId) return;
  await db.transaction(async (tx) => {
    const seat = await lockLiveFlySafeBooking(tx, notification.shopId, notification.bookingId);
    if (!seat?.flySafeRecipientSealed) return;
    const entries = openFlySafeExposures(
      seat.flySafeRecipientSealed,
      notification.shopId,
      notification.bookingId,
    );
    if (!entries) return;
    const exposure = entries.find((entry) => entry.id === notification.flySafeExposureId);
    if (!exposure || exposure.corrected || exposure.correctionId) return;
    const remaining = entries.filter((entry) => entry.id !== notification.flySafeExposureId);
    const sealed = remaining.length
      ? sealFlySafeExposures(remaining, notification.shopId, notification.bookingId)
      : null;
    if (remaining.length && !sealed) return;
    await tx
      .update(bookings)
      .set({
        flySafeRecipientSealed: sealed,
        flySafeHoursTold:
          remaining.at(-1)?.hours ?? (seat.flySafeRecipientUnknown ? seat.flySafeHoursTold : null),
      })
      .where(
        and(eq(bookings.id, notification.bookingId), eq(bookings.shopId, notification.shopId)),
      );
  });
}

/**
 * Seats on this departure told a fly-safe wait and not yet corrected, from
 * rows a reader already holds: the details form's warning, read off the
 * pulse's own seats so it costs no query.
 */
export function flySafeToldUncorrected(
  seats: readonly {
    status: string;
    flySafeHoursTold: number | null;
    flySafeCorrectedAt: Date | null;
  }[],
): number {
  return seats.filter(
    (seat) =>
      seatIsHeld(seat.status) && seat.flySafeHoursTold !== null && seat.flySafeCorrectedAt === null,
  ).length;
}
