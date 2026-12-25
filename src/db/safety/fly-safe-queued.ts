import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { DbExecutor } from "@/db/client";
import { flySafeCorrectionLease, leaseCleared } from "@/db/platform/lease";
import { bookings, people, peopleWithRemoved } from "@/db/schema";
import { seatHeld } from "@/db/trips/trips-queries";
import type { Notification } from "@/lib/messages/notifications";
import { openFlySafeExposures, sealFlySafeExposures } from "./fly-safe-exposures";

export async function lockLiveFlySafeBooking(tx: DbExecutor, shopId: string, bookingId: string) {
  await lockBoardingCertificationEvidence(tx, shopId, "boarding");
  const [snapshot] = await tx
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)));
  if (!snapshot) return null;
  const [person] = await tx
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(
        eq(peopleWithRemoved.id, snapshot.personId),
        eq(peopleWithRemoved.shopId, shopId),
        isNull(peopleWithRemoved.deletedAt),
        isNull(peopleWithRemoved.anonymizedAt),
      ),
    )
    .for("no key update");
  if (!person) return null;
  const [seat] = await lockSeatRows(
    tx
      .select()
      .from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId))),
  );
  // The evidence fence serializes merge/reassignment and erasure before this
  // read. Return the current subject's seat even when it differs from the
  // reminder's snapshot so recordFlySafeTold can clear a stale exposure.
  return seat ?? null;
}

/** Recheck the recipient provenance before a queued correction reaches a provider. */
// no-shop-ok: reads and writes only within the shop of the row it is handed
export async function queuedFlySafeCorrectionState(
  db: DbExecutor,
  notification: Extract<Notification, { kind: "fly_safe_correction" }>,
): Promise<"valid" | "stale" | "unavailable"> {
  const [seat] = await db
    .select({ sealed: bookings.flySafeRecipientSealed })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, bookings.shopId)))
    .where(
      and(
        eq(bookings.id, notification.seatId),
        eq(bookings.shopId, notification.shopId),
        seatHeld,
        isNull(people.anonymizedAt),
      ),
    )
    .limit(1);
  if (!seat) return "stale";
  if (!notification.correctionId) {
    await db
      .update(bookings)
      .set({ flySafeRecipientUnknown: true, flySafeCorrectedAt: null })
      .where(
        and(
          eq(bookings.id, notification.seatId),
          eq(bookings.shopId, notification.shopId),
          isNotNull(bookings.flySafeHoursTold),
        ),
      );
    return "stale";
  }
  if (!seat.sealed) return "stale";
  const entries = openFlySafeExposures(seat.sealed, notification.shopId, notification.seatId);
  if (!entries) return "unavailable";
  return entries.some(
    (entry) => entry.correctionId === notification.correctionId && entry.email === notification.to,
  )
    ? "valid"
    : "stale";
}

/** A rejected outbox row can only re-arm the recommendation it belongs to. */
export async function rearmFailedFlySafeCorrection(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; correctionId: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    const seat = await lockLiveFlySafeBooking(tx, input.shopId, input.bookingId);
    if (!seat) return;
    const entries = seat.flySafeRecipientSealed
      ? openFlySafeExposures(seat.flySafeRecipientSealed, input.shopId, input.bookingId)
      : null;
    const exposure = entries?.find((value) => value.correctionId === input.correctionId);
    if (!exposure && seat.flySafeCorrectionId !== input.correctionId) return;
    if (exposure) {
      exposure.corrected = false;
      exposure.correctionId = null;
    }
    const sealed = entries ? sealFlySafeExposures(entries, input.shopId, input.bookingId) : null;
    await tx
      .update(bookings)
      .set({
        flySafeCorrectedAt: null,
        flySafeRecipientSealed: sealed ?? seat.flySafeRecipientSealed,
        flySafeRecipientUnknown: seat.flySafeRecipientUnknown || !entries || !sealed,
        ...(seat.flySafeCorrectionId === input.correctionId
          ? {
              flySafeCorrectionId: null,
              ...leaseCleared(flySafeCorrectionLease),
            }
          : {}),
      })
      .where(and(eq(bookings.shopId, input.shopId), eq(bookings.id, input.bookingId)));
  });
}
