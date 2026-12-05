import { and, asc, eq, gt, isNull, lte } from "drizzle-orm";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb } from "@/db/client";
import { recordCancelByText } from "@/db/messages/inbound-messages";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import { bookings, people, shops, trips } from "@/db/schema";
import { liveTrip, notRehearsal, seatHeld } from "@/db/trips/trips";
import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import {
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { DAY_MS } from "@/lib/time/clock";

/** How far ahead a CANCEL is read as being about a seat. */
const CANCEL_LOOKAHEAD_MS = 7 * DAY_MS;

/**
 * **"Cancel" by text cancels nothing** (notifications-09). CANCEL is a carrier
 * opt-out word, so it also stops texts on every shop; CANCELAR is not one, so
 * texts go on (`parseSmsReply`). Neither touches a seat. For each seat under
 * that number in the next week, the shop gets an Inbox row naming it, and a
 * diver with an email gets their booking link to cancel it themselves.
 */
export async function noteCancelByText(
  db: AppDb,
  input: { phone: string; word: string; receivedAt: Date; providerMessageId: string },
  provider?: NotificationProvider,
): Promise<{ seats: number }> {
  const now = input.receivedAt;
  const seats = await db
    .select({
      bookingId: bookings.id,
      shopId: bookings.shopId,
      tripId: trips.id,
      personId: people.id,
      email: people.email,
      fullName: people.fullName,
      personLocale: people.locale,
      tripTitle: trips.title,
      shopName: shops.name,
      shopLocale: shops.defaultLocale,
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, bookings.shopId)))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        eq(people.phone, input.phone),
        isNull(people.deletedAt),
        isNull(people.anonymizedAt),
        seatHeld,
        eq(trips.status, "scheduled"),
        liveTrip(),
        notRehearsal(),
        gt(trips.startsAt, now),
        lte(trips.startsAt, new Date(now.getTime() + CANCEL_LOOKAHEAD_MS)),
      ),
    )
    .orderBy(asc(trips.startsAt));
  const origin = publicAppUrl();
  let filed = 0;
  for (const seat of seats) {
    const fresh = await recordCancelByText(db, {
      shopId: seat.shopId,
      personId: seat.personId,
      bookingId: seat.bookingId,
      phone: input.phone,
      word: input.word,
      receivedAt: now,
      providerMessageId: input.providerMessageId,
    });
    if (!fresh) continue;
    filed += 1;
    if (!seat.email || !origin) continue;
    const issued = await issueBookingCapability(db, {
      shopId: seat.shopId,
      bookingId: seat.bookingId,
      purpose: "readiness",
      expectedPersonId: seat.personId,
      expectedTripId: seat.tripId,
      now,
      delivered: true,
    });
    if (!issued) continue;
    await sendAndRecordNotification(
      db,
      {
        kind: "readiness_link",
        purpose: "cancel_by_text",
        bookingId: seat.bookingId,
        shopId: seat.shopId,
        to: seat.email,
        locale: recipientLocale(seat.personLocale, seat.shopLocale),
        diverName: seat.fullName,
        shopName: seat.shopName,
        tripTitle: seat.tripTitle,
        readinessUrl: new URL(readinessLinkPath(issued.token), `${origin}/`).toString(),
        expiresAt: issued.expiresAt,
        timezone: seat.timezone,
      },
      { provider },
    );
  }
  return { seats: filed };
}
