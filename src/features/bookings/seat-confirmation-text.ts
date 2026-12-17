import { and, eq } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { bookingRecipient } from "@/db/bookings/booking-address";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { DbExecutor } from "@/db/client";
import { recordNotificationDelivery } from "@/db/messages/notifications";
import { stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import { bookings, includingRemoved, peopleWithRemoved, shops, trips } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips";
import { readinessLinkPath, seatAddressIsLeadTyped } from "@/lib/bookings/booking-capabilities";
import {
  type CourtesyChannel,
  type CourtesyProviders,
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
  seatConfirmationText,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
} from "@/lib/messages/notifications";

/**
 * - `held`: nothing was meant to leave (rehearsal, demo shop), or a lead-typed number proves no one.
 * - `not_sent`: tried and failed. Never retried (the SMS budget is $50 a month).
 */
export type SeatConfirmationText =
  | { status: "sent"; channel: CourtesyChannel }
  | { status: "no_number" | "held" | "not_sent" };

/**
 * A staff-seated diver with a phone gets their readiness link by text (`sendCourtesyMessage`), one per seating, never retried. It is the same live capability the email carries.
 * Each sent text writes a `seat_text` delivery so a later carrier rejection stops counting the seat as textable (`textableSeats`).
 * `tracked` (no email): a sent text writes the `booking_confirmation` row; a failed one would offer a resend with no email.
 */
export async function textStaffSeatingConfirmation(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  options: { tracked: boolean; providers?: CourtesyProviders },
): Promise<SeatConfirmationText> {
  const read = (executor: DbExecutor) =>
    executor
      .select({
        person: bookingRecipient(peopleWithRemoved),
        tripId: trips.id,
        startsAt: trips.startsAt,
        isRehearsal: trips.isRehearsal,
        shopName: shops.name,
        isDemo: shops.isDemo,
        timezone: shops.timezone,
        defaultLocale: shops.defaultLocale,
        contactTypedByLeadAt: bookings.contactTypedByLeadAt,
        claimedAt: bookings.claimedAt,
      })
      .from(bookings)
      .innerJoin(
        includingRemoved(peopleWithRemoved),
        and(
          eq(peopleWithRemoved.id, bookings.personId),
          eq(peopleWithRemoved.shopId, bookings.shopId),
        ),
      )
      .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
      .innerJoin(shops, eq(shops.id, bookings.shopId))
      .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
      .limit(1);

  const [observed] = await read(db);
  if (!observed || !smsRecipient(observed.person.phone)) return { status: "no_number" };
  // Rehearsals (ADR 20261012-rehearsal-departures) and demo shops send nothing; a lead-typed minor's number cannot prove a guardian.
  if (observed.isRehearsal || observed.isDemo || seatAddressIsLeadTyped(observed)) {
    return { status: "held" };
  }
  const origin = publicAppUrl();
  if (!origin) return { status: "not_sent" };

  const outcome = await withErasureCoordinatedBookingSend(
    db,
    {
      shopId,
      bookingId,
      expectedPersonId: observed.person.id,
      expectedTripId: observed.tripId,
      expectedPhone: observed.person.phone,
    },
    async (tx): Promise<SeatConfirmationText> => {
      const [row] = await read(tx);
      const to = smsRecipient(row?.person.phone);
      if (!row || !to) return { status: "no_number" };
      const capability = await issueBookingCapability(tx, {
        shopId,
        bookingId,
        purpose: "readiness",
        expectedPersonId: observed.person.id,
        expectedTripId: observed.tripId,
        delivered: true,
      });
      if (!capability) return { status: "not_sent" };
      const locale = recipientLocale(row.person.locale, row.defaultLocale);
      const providers = options.providers ?? (await textProviders(tx, shopId));
      const { channel, delivery } = await sendCourtesyMessage(
        {
          to,
          shopName: row.shopName,
          locale,
          body: seatConfirmationText({
            locale,
            shopName: row.shopName,
            startsAt: row.startsAt,
            timezone: row.timezone,
            readinessUrl: new URL(readinessLinkPath(capability.token), `${origin}/`).toString(),
          }),
        },
        providers,
        { signal: notificationProviderSignal() },
      );
      if (delivery.status !== "sent") return { status: "not_sent" };
      // The provider message id lets a later SMS receipt find this seat.
      await recordNotificationDelivery(tx, { shopId, bookingId, kind: "seat_text", delivery });
      if (options.tracked) {
        await recordNotificationDelivery(tx, {
          shopId,
          bookingId,
          kind: "booking_confirmation",
          delivery,
        });
      }
      return { status: "sent", channel };
    },
  );
  return outcome ?? { status: "not_sent" };
}

async function textProviders(db: DbExecutor, shopId: string): Promise<CourtesyProviders> {
  const senders = await whatsAppProvidersForShops(db, [shopId]);
  return {
    sms: stopListedSmsProvider(db, smsProviderFromEnvironment()),
    whatsapp: senders.get(shopId) ?? null,
  };
}
