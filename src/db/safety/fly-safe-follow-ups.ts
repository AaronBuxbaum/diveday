import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { inLongList } from "@/db/platform/query-helpers";
import {
  bookings,
  notificationSendQueue,
  people,
  peopleWithRemoved,
  shops,
  trips,
} from "@/db/schema";
import { notRehearsal } from "@/db/trips/trips-live";
import { nowDate } from "@/lib/time/clock";
import { openFlySafeExposures } from "./fly-safe-exposures";
import { readReminderFlySafeHours } from "./fly-safe-plan";

type FlySafeFollowUp = {
  bookingId: string;
  name: string;
  status: "queued" | "follow_up";
  fingerprint: string;
  trip: { id: string; title: string; startsAt: Date };
};

/**
 * Staff-visible state, derived from the durable queue and exposure ledger, on one departure or every one:
 * in departure, diver-name, and booking order.
 */
async function readFlySafeFollowUps(
  db: DbExecutor,
  input: { shopId: string; tripId?: string; includeAcknowledged?: boolean },
): Promise<FlySafeFollowUp[]> {
  const seats = await db
    .select({
      id: bookings.id,
      personId: bookings.personId,
      participantType: bookings.participantType,
      name: people.fullName,
      sealed: bookings.flySafeRecipientSealed,
      unknown: bookings.flySafeRecipientUnknown,
      acknowledged: bookings.flySafeAcknowledgementFingerprint,
      trip: { id: trips.id, title: trips.title, startsAt: trips.startsAt },
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, input.shopId)))
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, input.shopId)))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        input.tripId ? eq(trips.id, input.tripId) : undefined,
        notRehearsal(trips),
        isNotNull(bookings.flySafeHoursTold),
        isNull(people.anonymizedAt),
      ),
    );
  const [anySeat] = seats;
  if (!anySeat) return [];
  const entriesBySeat = seats.map((seat) => ({
    seat,
    entries: seat.sealed ? openFlySafeExposures(seat.sealed, input.shopId, seat.id) : null,
  }));
  const keys = entriesBySeat.flatMap(({ seat, entries }) =>
    (entries ?? [])
      .filter((entry) => entry.correctionId)
      .map((entry) => `fly-safe-correction/${seat.id}/${entry.correctionId}`),
  );
  const queued = keys.length
    ? await db
        .select({ key: notificationSendQueue.idempotencyKey, status: notificationSendQueue.status })
        .from(notificationSendQueue)
        .where(
          and(
            eq(notificationSendQueue.shopId, input.shopId),
            inLongList(notificationSendQueue.idempotencyKey, keys),
          ),
        )
    : [];
  const queueByKey = new Map(queued.map((row) => [row.key, row.status]));
  const plans = await readReminderFlySafeHours(
    db,
    { id: input.shopId, timezone: anySeat.timezone },
    seats,
  );
  const followUps = entriesBySeat.flatMap(({ seat, entries }, index): FlySafeFollowUp[] => {
    const hours = plans[index] ?? null;
    let pending = false;
    let followUp = seat.unknown || !entries;
    const affected: string[] = [];
    for (const entry of entries ?? []) {
      const state = entry.correctionId
        ? queueByKey.get(`fly-safe-correction/${seat.id}/${entry.correctionId}`)
        : undefined;
      if (state === "queued" || state === "processing") {
        pending = true;
        affected.push(entry.id);
      } else if (
        (state === "failed" && entry.corrected) ||
        (!entry.corrected && entry.hours !== hours)
      ) {
        followUp = true;
        affected.push(entry.id);
      }
    }
    if (!followUp && !pending) return [];
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([seat.personId, hours, seat.unknown || !entries, affected.sort()]))
      .digest("hex");
    if (!input.includeAcknowledged && seat.acknowledged === fingerprint) return [];
    return [
      {
        bookingId: seat.id,
        name: seat.name,
        status: followUp ? "follow_up" : "queued",
        fingerprint,
        trip: seat.trip,
      },
    ];
  });
  return followUps.sort((a, b) => {
    const byTripTime = a.trip.startsAt.getTime() - b.trip.startsAt.getTime();
    if (byTripTime !== 0) return byTripTime;
    const leftName = a.name.toLowerCase();
    const rightName = b.name.toLowerCase();
    if (leftName < rightName) return -1;
    if (leftName > rightName) return 1;
    if (a.bookingId < b.bookingId) return -1;
    if (a.bookingId > b.bookingId) return 1;
    return 0;
  });
}

/** Trip-specific view, without the acknowledgement token. */
export async function listFlySafeFollowUps(
  db: AppDb,
  input: { shopId: string; tripId: string; now?: Date },
) {
  return (await readFlySafeFollowUps(db, input)).map(
    ({ fingerprint: _fingerprint, trip: _trip, ...item }) => item,
  );
}

/** Resolve only the exact state the staff member reviewed; never mark email as delivered. */
export async function acknowledgeFlySafeFollowUp(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    actorPersonId: string;
    fingerprint: string;
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.id, input.actorPersonId),
          eq(peopleWithRemoved.shopId, input.shopId),
          isNull(peopleWithRemoved.deletedAt),
          isNull(peopleWithRemoved.anonymizedAt),
        ),
      )
      .limit(1)
      // A shared lock blocks erasure but is compatible with identity repointing's person reads.
      .for("share");
    if (!actor) return false;
    const [seat] = await lockSeatRows(
      tx
        .select()
        .from(bookings)
        .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId))),
    );
    if (!seat) return false;
    const task = (
      await readFlySafeFollowUps(tx, {
        shopId: input.shopId,
        tripId: seat.tripId,
        includeAcknowledged: true,
      })
    ).find((item) => item.bookingId === seat.id);
    if (!task || task.fingerprint !== input.fingerprint) return false;
    await tx
      .update(bookings)
      .set({
        flySafeAcknowledgementFingerprint: task.fingerprint,
        flySafeAcknowledgedAt: nowDate(),
        flySafeAcknowledgedByPersonId: actor.id,
      })
      .where(and(eq(bookings.id, seat.id), eq(bookings.shopId, input.shopId)));
    return true;
  });
}

/** The same follow-up list, on every trip. */
export async function listShopFlySafeFollowUps(db: AppDb, input: { shopId: string; now?: Date }) {
  return (await readFlySafeFollowUps(db, { shopId: input.shopId })).map(({ trip, ...item }) => ({
    ...item,
    tripId: trip.id,
    tripTitle: trip.title,
  }));
}
