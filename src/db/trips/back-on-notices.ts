import { and, eq, getViewSelectedFields, isNull, lt, sql } from "drizzle-orm";
import { bookingAddress } from "@/db/bookings/booking-address";
import type { AppDb } from "@/db/client";
import { heldQueuedOfKind, heldSendValues } from "@/db/messages/held-send-rows";
import { sendNotification } from "@/db/messages/notifications";
import {
  bookingPayments,
  bookings,
  notificationSendQueue,
  people,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { type BackOnNoticePayload, heldSendRunAt } from "@/lib/messages/held-sends";
import {
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { type DepartureCallChannels, departureCallTexter } from "./departure-call-texts";
import { notRehearsal } from "./trips-live";
import { seatHeld } from "./trips-queries";

/** A seat stamped within this of the return was already booked: the demo shop spaces its rows apart. */
const SAME_MOMENT_MS = 1_000;

export type BackOnNoticeOutcome = { told: number; failed: number };

/**
 * Seats held since before the return, so everyone here heard it was off. Told are those with an
 * identity the desk settled and money still in; the rest are for staff to call.
 */
async function heldSeats(db: AppDb, shopId: string, tripId: string, backOnAt: Date) {
  const rows = await db
    .select({
      bookingId: bookings.id,
      fullName: people.fullName,
      email: bookingAddress(people),
      phone: people.phone,
      locale: people.locale,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      paymentStatus: bookingPayments.status,
    })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, shopId)))
    .leftJoin(
      bookingPayments,
      and(eq(bookingPayments.bookingId, bookings.id), eq(bookingPayments.shopId, shopId)),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatHeld,
        lt(bookings.createdAt, new Date(backOnAt.getTime() + SAME_MOMENT_MS)),
      ),
    );
  const paidUp = rows.filter((row) => row.paymentStatus !== "refunded");
  const toTell = paidUp.filter((row) => row.identityUnconfirmedAt === null);
  return {
    toTell,
    refunded: rows.length - paidUp.length,
    unconfirmed: paidUp.length - toTell.length,
  };
}

/** A departure whose divers are waiting to hear. One on a conditions hold is not back on yet. */
async function untoldDeparture(db: AppDb, shopId: string, tripId: string) {
  const [row] = await db
    .select({ trip: getViewSelectedFields(trips), shop: shops })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), notRehearsal(trips)))
    .limit(1);
  if (!row) return null;
  const { trip, shop } = row;
  const { backOnUntoldAt } = trip;
  const isRunning = trip.status === "scheduled" && !trip.conditionsHold;
  if (!backOnUntoldAt || !isRunning || hasSailed(trip.startsAt, nowDate())) return null;
  return { trip, shop, backOnUntoldAt };
}

export type BackOnDivers = { toTell: number; refunded: number; unconfirmed: number };

/** What the trip page offers after a reinstatement; null when nobody is waiting to hear. */
export async function backOnOffer(
  db: AppDb,
  shopId: string,
  tripId: string,
): Promise<BackOnDivers | null> {
  const departure = await untoldDeparture(db, shopId, tripId);
  if (!departure) return null;
  const seats = await heldSeats(db, shopId, tripId, departure.backOnUntoldAt);
  const divers = { ...seats, toTell: seats.toTell.length };
  return divers.toTell + divers.refunded + divers.unconfirmed > 0 ? divers : null;
}

/**
 * Hold the notice for the departure's current return; null when there is nothing to say. A second
 * hold replaces the first, so one Undo takes the message back.
 */
export async function holdBackOnNotice(
  db: AppDb,
  input: { shopId: string; tripId: string; actorPersonId: string | null },
): Promise<{ id: string; runAt: Date } | null> {
  const departure = await untoldDeparture(db, input.shopId, input.tripId);
  if (!departure) return null;
  const payload: BackOnNoticePayload = {
    kind: "back_on_notice",
    tripId: input.tripId,
    backOnAt: departure.backOnUntoldAt.toISOString(),
  };
  return db.transaction(async (tx) => {
    await tx
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, input.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .for("update");
    await tx
      .delete(notificationSendQueue)
      .where(
        and(
          heldQueuedOfKind(input.shopId, "back_on_notice"),
          sql`${notificationSendQueue.intent}->>'tripId' = ${input.tripId}`,
        ),
      );
    const [held] = await tx
      .insert(notificationSendQueue)
      .values(heldSendValues({ ...input, payload, runAt: heldSendRunAt(payload, nowDate()) }))
      .returning({ id: notificationSendQueue.id, runAt: notificationSendQueue.nextAttemptAt });
    return held ?? null;
  });
}

/**
 * **Tell the divers still on a reinstated departure that it is back on**, by email in their own
 * language and by text. The return is claimed first, by the instant the staffer saw, so two holds
 * tell everyone once, and a departure called off again during the hold tells nobody.
 */
export async function sendBackOnNotices(
  db: AppDb,
  shopId: string,
  payload: BackOnNoticePayload,
  options: { provider?: NotificationProvider; texts?: DepartureCallChannels } = {},
): Promise<BackOnNoticeOutcome> {
  const outcome: BackOnNoticeOutcome = { told: 0, failed: 0 };
  const origin = publicAppUrl();
  const departure = await untoldDeparture(db, shopId, payload.tripId);
  if (!origin || !departure) return outcome;
  const { trip, shop } = departure;
  const backOnAt = new Date(payload.backOnAt);
  const claimed = await db
    .update(tripsWithDeleted)
    .set({ backOnUntoldAt: null })
    .where(
      and(
        eq(tripsWithDeleted.id, trip.id),
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.status, "scheduled"),
        eq(tripsWithDeleted.backOnUntoldAt, backOnAt),
      ),
    )
    .returning({ id: tripsWithDeleted.id });
  if (claimed.length === 0) return outcome;
  const tripUrl = new URL(publicTripPath(shop.slug, trip.id), `${origin}/`).toString();
  const text = await departureCallTexter(db, shop, trip.id, "backOn", options.texts);
  const { toTell } = await heldSeats(db, shopId, trip.id, backOnAt);
  for (const seat of toTell) {
    const locale = recipientLocale(seat.locale, shop.defaultLocale);
    const emailed = seat.email
      ? await sendNotification(
          db,
          {
            kind: "trip_back_on",
            seatId: seat.bookingId,
            tripId: trip.id,
            shopId,
            to: seat.email,
            locale,
            diverName: seat.fullName,
            shopName: shop.name,
            tripTitle: trip.title,
            startsAt: trip.startsAt,
            timezone: shop.timezone,
            tripUrl,
            backOnAt,
          },
          options.provider,
        )
      : null;
    const texted = await text({
      phone: seat.phone,
      locale,
      tripTitle: trip.title,
      startsAt: trip.startsAt,
      url: tripUrl,
    });
    if (emailed?.status === "sent" || texted?.delivery.status === "sent") outcome.told += 1;
    else outcome.failed += 1;
  }
  return outcome;
}
