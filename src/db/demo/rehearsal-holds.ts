import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  checkoutsOfEitherPurpose,
  includingDeleted,
  interests,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import type { Notification, NotificationDelivery } from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { isUuid } from "@/lib/platform/uuid";

/**
 * What a send held back for a rehearsal reports. Non-retryable, so it is never
 * queued, and coded, so a delivery row reads "rehearsal" rather than an error
 * someone should chase. The same shape the provider gives a reserved test
 * address (`reservedTestRecipientDelivery`).
 */
export const REHEARSAL_HELD_DELIVERY = {
  status: "failed",
  retryable: false,
  errorCode: "rehearsal_departure",
} as const satisfies NotificationDelivery;

/** The handles a notification carries that lead back to a departure. */
type TripHandles = {
  tripId?: string;
  bookingId?: string;
  interestId?: string;
  checkoutId?: string;
  waiverRecordId?: string;
};

function tripHandlesOf(notification: Notification): TripHandles {
  const handles: TripHandles = {};
  const fields: Record<string, unknown> = notification;
  for (const key of [
    "tripId",
    "bookingId",
    "interestId",
    "checkoutId",
    "waiverRecordId",
  ] as const) {
    const value = fields[key];
    if (typeof value === "string" && isUuid(value)) handles[key] = value;
  }
  // A kind not tracked per booking names its booking `seatId` (a fly-safe
  // correction, a departure note, a conditions hold); resolve it through the
  // same tenant-scoped booking path as every other booking-bound notice.
  const seatId = fields.seatId;
  if (typeof seatId === "string" && isUuid(seatId)) handles.bookingId = seatId;
  return handles;
}

/**
 * **Is this message about a rehearsal?** Asked of every outbound email before
 * a provider sees it (`sendNotification`, `sendNotificationBatch`, the retry
 * drain).
 *
 * Every kind that is about a departure carries one handle back to it — the
 * departure itself, a seat, an interest, a checkout or a
 * signed release —
 * and each is resolved inside the notification's own shop. A kind that carries
 * none of them is not held here: crew changes are dropped where they are
 * recorded (`src/db/crew-and-boats/crew-notices.ts`), a last-minute deal is refused where it
 * is composed (`src/features/money/trip-promos.ts`), and the rest (account mail, the
 * Monday digest, gear) are not about a departure at all.
 */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function notificationHeldForRehearsal(
  db: DbExecutor,
  notification: Notification,
): Promise<boolean> {
  if (!("shopId" in notification) || typeof notification.shopId !== "string") return false;
  const shopId = notification.shopId;
  const handles = tripHandlesOf(notification);
  const tripIds = new Set<string>();
  if (handles.tripId) tripIds.add(handles.tripId);
  if (handles.bookingId) {
    const [row] = await db
      .select({ tripId: bookings.tripId })
      .from(bookings)
      .where(and(eq(bookings.id, handles.bookingId), eq(bookings.shopId, shopId)))
      .limit(1);
    if (row) tripIds.add(row.tripId);
  }
  if (handles.interestId) {
    const [row] = await db
      .select({ tripId: interests.tripId })
      .from(interests)
      .where(and(eq(interests.id, handles.interestId), eq(interests.shopId, shopId)))
      .limit(1);
    if (row?.tripId) tripIds.add(row.tripId);
  }
  if (handles.checkoutId) {
    const [row] = await db
      .select({ tripId: checkoutsOfEitherPurpose.tripId })
      .from(checkoutsOfEitherPurpose)
      .where(
        and(
          eq(checkoutsOfEitherPurpose.id, handles.checkoutId),
          eq(checkoutsOfEitherPurpose.shopId, shopId),
        ),
      )
      .limit(1);
    if (row) tripIds.add(row.tripId);
  }
  if (handles.waiverRecordId) {
    // A guardian's copy of a release signed for a seat on a rehearsal.
    const [row] = await db
      .select({ tripId: bookings.tripId })
      .from(waiverRecords)
      .innerJoin(bookings, eq(bookings.id, waiverRecords.bookingId))
      .where(and(eq(waiverRecords.id, handles.waiverRecordId), eq(waiverRecords.shopId, shopId)))
      .limit(1);
    if (row) tripIds.add(row.tripId);
  }
  if (tripIds.size === 0) return false;
  const [rehearsal] = await db
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        inArray(tripsWithDeleted.id, [...tripIds]),
        eq(tripsWithDeleted.isRehearsal, true),
      ),
    )
    .limit(1);
  if (!rehearsal) return false;
  // Codes and ids only: the payload carries an address.
  log("notification.held_for_rehearsal", "info", { shopId, kind: notification.kind });
  return true;
}
