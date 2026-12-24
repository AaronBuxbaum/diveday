import { and, eq, getViewSelectedFields } from "drizzle-orm";
import { bookingRecipient } from "@/db/bookings/booking-address";
import type { AppDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  people,
  peopleWithRemoved,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import type { DiverLocale } from "@/i18n/settings";
import { type NotificationProvider, recipientLocale } from "@/lib/messages/notifications/index";
import { toEmailOrNull } from "@/lib/people/email";
import { log } from "@/lib/platform/log";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { nowDate } from "@/lib/time/clock";

/**
 * The form answers with a neutral page, so the address that holds the seat is told instead, about its own seat only.
 * Five an hour per booking (`readinessLinkResendByBooking`, own key space); no link, so nothing rotates. Never throws.
 */
export type SeatAlreadyHeldOutcome = "sent" | "not_sent" | "throttled" | "skipped";

export async function tellSeatAlreadyHeld(
  db: AppDb,
  input: { shopId: string; bookingId: string },
  options: { provider?: NotificationProvider; now?: Date } = {},
): Promise<SeatAlreadyHeldOutcome> {
  try {
    const [row] = await db
      .select({
        booking: bookings,
        person: bookingRecipient(peopleWithRemoved),
        trip: tripsWithDeleted,
        shop: shops,
      })
      .from(bookings)
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        and(
          eq(peopleWithRemoved.id, bookings.personId),
          eq(peopleWithRemoved.shopId, bookings.shopId),
        ),
      )
      .innerJoin(
        includingDeleted(tripsWithDeleted),
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, bookings.shopId)),
      )
      .innerJoin(shops, eq(shops.id, bookings.shopId))
      .where(
        and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId), seatNotCancelled),
      )
      .limit(1);
    if (!row?.person.email) return "skipped";
    const limit = await checkRateLimit(
      rateLimitKey("seat-already-held", input.bookingId),
      RATE_LIMITS.readinessLinkResendByBooking,
    );
    if (!limit.allowed) return "throttled";
    const delivery = await sendNotification(
      db,
      {
        kind: "seat_already_held",
        heldBookingId: row.booking.id,
        shopId: input.shopId,
        to: row.person.email,
        locale: recipientLocale(row.person.locale, row.shop.defaultLocale),
        diverName: row.person.fullName,
        shopName: row.shop.name,
        tripTitle: row.trip.title,
        startsAt: row.trip.startsAt,
        timezone: row.shop.timezone,
        requestedAt: options.now ?? nowDate(),
      },
      options.provider,
    );
    return delivery.status === "sent" ? "sent" : "not_sent";
  } catch (error) {
    log("seat_already_held.failed", "error", {
      bookingId: input.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return "not_sent";
  }
}

/** Found again after the party rolled back: the refusal names the member, not the seat. Null for no address or an in-party duplicate. */
export async function heldSeatOnTrip(
  db: AppDb,
  input: { shopId: string; tripId: string; email: string },
): Promise<{ shopId: string; bookingId: string } | null> {
  const address = toEmailOrNull(input.email);
  if (!address) return null;
  const [held] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, bookings.shopId)))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        eq(people.email, address),
        seatNotCancelled,
      ),
    )
    .limit(1);
  return held ? { shopId: input.shopId, bookingId: held.id } : null;
}

/** `createBookingParty` rolls back every seat when one member already holds one; the lead's typed address is told without saying who or why. Five an hour per address and departure; no link; never throws. */
export async function tellPartyNotBooked(
  db: AppDb,
  input: { shopId: string; tripId: string; to: string; leadName: string; locale: DiverLocale },
  options: { provider?: NotificationProvider; now?: Date } = {},
): Promise<SeatAlreadyHeldOutcome> {
  try {
    const [row] = await db
      .select({ trip: getViewSelectedFields(trips), shop: shops })
      .from(trips)
      .innerJoin(shops, eq(shops.id, trips.shopId))
      .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
      .limit(1);
    if (!row) return "skipped";
    const limit = await checkRateLimit(
      rateLimitKey("party-not-booked", input.shopId, input.tripId, input.to.trim().toLowerCase()),
      RATE_LIMITS.readinessLinkResendByBooking,
    );
    if (!limit.allowed) return "throttled";
    const delivery = await sendNotification(
      db,
      {
        kind: "party_not_booked",
        shopId: input.shopId,
        tripId: input.tripId,
        to: input.to.trim(),
        locale: input.locale,
        leadName: input.leadName,
        shopName: row.shop.name,
        tripTitle: row.trip.title,
        startsAt: row.trip.startsAt,
        timezone: row.shop.timezone,
        requestedAt: options.now ?? nowDate(),
      },
      options.provider,
    );
    return delivery.status === "sent" ? "sent" : "not_sent";
  } catch (error) {
    log("party_not_booked.failed", "error", {
      tripId: input.tripId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return "not_sent";
  }
}
