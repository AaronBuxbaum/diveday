import { and, eq, isNull } from "drizzle-orm";
import { bookingAddress } from "@/db/bookings/booking-address";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { DbExecutor } from "@/db/client";
import { currentSendActor, scopedSendActor, withSendActor } from "@/db/messages/send-actor";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import { bookings, peopleWithRemoved, shops } from "@/db/schema";
import { lockTripRevisionNotificationFence } from "@/db/trips/trip-revision-notification-fence";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { lockBoardingCertificationEvidence } from "./boarding-certification-snapshot";

async function actorForSend(db: DbExecutor) {
  const scoped = scopedSendActor();
  if (scoped !== undefined) return scoped;
  return isTransactionExecutor(db) ? null : currentSendActor();
}

/**
 * Keep erasure and a provider invocation in one order. Erasure takes the
 * exclusive boarding/evidence lock before it locks a person; sends take the
 * shared form first, then the person, then the booking. Reschedule retries can
 * also take the shop row first, before every other fence, to freeze inherited
 * message details while settings edits use their ordinary shop-row update.
 * The provider callback
 * runs while those locks remain held, so an erasure either wins first and
 * suppresses the send, or commits after the provider invocation has finished.
 */
export async function withErasureCoordinatedBookingSend<T>(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    expectedPersonId: string | null;
    expectedTripId?: string | null;
    expectedEmail?: string | null;
    expectedPhone?: string | null;
    allowCancelled?: boolean;
    tripRevisionFence?: boolean;
    shopMaterialFence?: boolean;
  },
  send: (tx: DbExecutor) => Promise<T>,
): Promise<T | null> {
  const actor = await actorForSend(db);
  const coordinate = async (tx: DbExecutor) => {
    if (input.shopMaterialFence) {
      // Bound this first row-lock wait too; the trip fence applies the same
      // timeout later, but cannot protect a transaction blocked here.
      await boundLockWaits(tx);
      // Shop setters update this row only. Lock it before trip/evidence/person/
      // booking locks so the live message-material check stays true to dispatch.
      const [shop] = await tx
        .select({ id: shops.id })
        .from(shops)
        .where(eq(shops.id, input.shopId))
        .for("share")
        .limit(1);
      if (!shop) return null;
    }
    if (input.tripRevisionFence && input.expectedTripId) {
      await lockTripRevisionNotificationFence(tx, input.shopId, input.expectedTripId, "dispatch");
    }
    await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
    const [recipient] = await tx
      .select({
        personId: peopleWithRemoved.id,
        tripId: bookings.tripId,
        email: bookingAddress(peopleWithRemoved),
        phone: peopleWithRemoved.phone,
      })
      .from(bookings)
      .innerJoin(
        peopleWithRemoved,
        and(
          eq(peopleWithRemoved.id, bookings.personId),
          eq(peopleWithRemoved.shopId, input.shopId),
        ),
      )
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          isNull(peopleWithRemoved.deletedAt),
          isNull(peopleWithRemoved.anonymizedAt),
          isNull(peopleWithRemoved.mergedIntoPersonId),
        ),
      )
      // Match erasure's person-before-booking ordering, but do not lock the
      // booking until after the subject identity and contact have been checked.
      .for("update", { of: peopleWithRemoved });
    if (
      !recipient ||
      recipient.personId !== input.expectedPersonId ||
      (input.expectedTripId !== undefined && recipient.tripId !== input.expectedTripId) ||
      (input.expectedEmail !== undefined && recipient.email !== input.expectedEmail) ||
      (input.expectedPhone !== undefined && recipient.phone !== input.expectedPhone)
    ) {
      return null;
    }

    const [booking] = await lockSeatRows(
      tx
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            eq(bookings.personId, recipient.personId),
            input.expectedTripId === undefined ? undefined : eq(bookings.tripId, recipient.tripId),
            input.allowCancelled ? undefined : seatNotCancelled,
          ),
        ),
    );
    if (!booking) return null;

    return withSendActor(actor, () => send(tx));
  };
  return isTransactionExecutor(db) ? coordinate(db) : db.transaction(coordinate);
}

/**
 * Serialize a person-scoped provider send with erasure. The evidence advisory
 * lock comes first, matching merge and erasure; the person row then protects
 * both the send and its tracking writes until commit.
 */
export async function withErasureCoordinatedPersonSend<T>(
  db: DbExecutor,
  input: {
    shopId: string;
    personId: string;
    expectedEmail?: string | null;
    expectedPhone?: string | null;
  },
  send: (tx: DbExecutor) => Promise<T>,
): Promise<T | null> {
  const actor = await actorForSend(db);
  const coordinate = async (tx: DbExecutor) => {
    await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
    const [person] = await tx
      .select({
        email: peopleWithRemoved.email,
        phone: peopleWithRemoved.phone,
      })
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.id, input.personId),
          eq(peopleWithRemoved.shopId, input.shopId),
          isNull(peopleWithRemoved.deletedAt),
          isNull(peopleWithRemoved.anonymizedAt),
          isNull(peopleWithRemoved.mergedIntoPersonId),
        ),
      )
      .for("no key update")
      .limit(1);
    if (
      !person ||
      (input.expectedEmail !== undefined && person.email !== input.expectedEmail) ||
      (input.expectedPhone !== undefined && person.phone !== input.expectedPhone)
    )
      return null;
    return withSendActor(actor, () => send(tx));
  };
  return isTransactionExecutor(db) ? coordinate(db) : db.transaction(coordinate);
}
