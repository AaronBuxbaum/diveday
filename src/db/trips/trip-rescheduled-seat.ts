import { and, eq, getViewSelectedFields, sql } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { bookingAddress } from "@/db/bookings/booking-address";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  notificationProviderForDb,
  recordNotificationDelivery,
  sendAndRecordNotification,
} from "@/db/messages/notifications";
import { isSmsOptedOut, stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import {
  bookings,
  people,
  type peopleWithRemoved,
  shops,
  trips,
  type tripsWithDeleted,
} from "@/db/schema";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import {
  type CourtesyProvider,
  type NotificationDelivery,
  type NotificationProvider,
  notificationProviderSignal,
  notificationTripTitle,
  publicAppUrl,
  recipientLocale,
  rescheduledText,
  type SmsProvider,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
} from "@/lib/messages/notifications";
import { meetingPointForMessage, meetingPointOfRows } from "@/lib/trips/meeting-point";

export type SendRescheduleNoticesOptions = {
  now?: Date;
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  whatsAppProviders?: Map<string, CourtesyProvider>;
  /** Origin for readiness links; defaults to the configured public app URL. */
  appOrigin?: string | null;
};

type SeatChannels = {
  emailProvider: NotificationProvider;
  smsProvider: SmsProvider;
  whatsApp: CourtesyProvider | null;
  origin: string | null;
};

export async function seatChannels(
  db: AppDb,
  shopId: string,
  options: SendRescheduleNoticesOptions,
): Promise<SeatChannels> {
  return {
    emailProvider: notificationProviderForDb(options.emailProvider),
    smsProvider: stopListedSmsProvider(db, options.smsProvider ?? smsProviderFromEnvironment()),
    whatsApp:
      (options.whatsAppProviders ?? (await whatsAppProvidersForShops(db, [shopId]))).get(shopId) ??
      null,
    origin: options.appOrigin === undefined ? publicAppUrl() : options.appOrigin,
  };
}

/**
 * Tell one seat its new time, by its usual channel: the email on the seat's own
 * person record with the courtesy text riding a delivered email, or the
 * courtesy text alone when there is no email. `seatMovedAt` marks a seat that
 * moved to another departure rather than a departure that moved. `capability`
 * is the seat's readiness link when the caller minted it ahead (a whole
 * departure's, in one insert); left out, one is minted here.
 */
export async function tellSeat(
  db: AppDb,
  input: {
    shop: typeof shops.$inferSelect;
    trip: typeof tripsWithDeleted.$inferSelect;
    booking: typeof bookings.$inferSelect;
    person: typeof peopleWithRemoved.$inferSelect;
    previousStartsAt: Date;
    meetingPoint: ReturnType<typeof meetingPointForMessage> | undefined;
    channels: SeatChannels;
    now: Date;
    seatMovedAt?: Date;
  },
): Promise<"told" | "failed" | "identity-held" | "skipped" | "stale"> {
  const { shop, trip, booking, person } = input;
  const result = await withErasureCoordinatedBookingSend(
    db,
    {
      shopId: shop.id,
      bookingId: booking.id,
      expectedPersonId: person.id,
      expectedTripId: trip.id,
      expectedEmail: person.email,
      expectedPhone: person.phone,
      // Match retry dispatch lock order: shop material, trip revision, then
      // erasure/person/booking locks. The snapshot above is pre-fence.
      tripRevisionFence: true,
      shopMaterialFence: true,
    },
    async (tx) => {
      const [currentSnapshot] = await tx
        .select({ trip: getViewSelectedFields(trips), shop: shops })
        .from(trips)
        .innerJoin(shops, eq(shops.id, trips.shopId))
        .where(and(eq(trips.id, trip.id), eq(trips.shopId, shop.id)))
        .limit(1);
      const currentMeetingPoint = currentSnapshot
        ? meetingPointForMessage(meetingPointOfRows(currentSnapshot.shop, currentSnapshot.trip))
        : null;
      const snapshotMeetingPoint = meetingPointForMessage(meetingPointOfRows(shop, trip));
      if (
        currentSnapshot?.trip.status !== "scheduled" ||
        currentSnapshot.trip.isRehearsal ||
        currentSnapshot.trip.revision !== trip.revision ||
        currentSnapshot.trip.startsAt.getTime() !== trip.startsAt.getTime() ||
        currentSnapshot.trip.endsAt.getTime() !== trip.endsAt.getTime() ||
        notificationTripTitle(currentSnapshot.trip.title) !== notificationTripTitle(trip.title) ||
        currentSnapshot.trip.courseId !== trip.courseId ||
        currentSnapshot.shop.name !== shop.name ||
        currentSnapshot.shop.timezone !== shop.timezone ||
        currentSnapshot.shop.defaultLocale !== shop.defaultLocale ||
        (!trip.courseId && currentSnapshot.shop.dockCallMinutes !== shop.dockCallMinutes) ||
        JSON.stringify(currentMeetingPoint) !== JSON.stringify(snapshotMeetingPoint)
      ) {
        return "stale" as const;
      }
      const [current] = await tx
        .select({ identityUnconfirmedAt: bookings.identityUnconfirmedAt, status: bookings.status })
        .from(bookings)
        .where(and(eq(bookings.id, booking.id), eq(bookings.shopId, shop.id)))
        .limit(1);
      if (!current || !seatIsHeld(current.status)) return "skipped" as const;
      if (current.identityUnconfirmedAt) {
        await tx
          .update(bookings)
          .set({
            rescheduleMissedFrom: sql`coalesce(${bookings.rescheduleMissedFrom}, ${input.previousStartsAt.toISOString()}::timestamptz)`,
            rescheduleMissedPlace: input.meetingPoint
              ? true
              : sql`${bookings.rescheduleMissedPlace}`,
          })
          .where(and(eq(bookings.id, booking.id), eq(bookings.shopId, shop.id)));
        return "identity-held" as const;
      }
      return tellSeatWithinFence(tx, input);
    },
  );
  if (result !== null) return result;
  // The erasure fence also refuses a contact that changed after the initial
  // seat scan. Re-hold only when the same live person still owns the same
  // active seat; erasure, reassignment, cancellation and trip changes remain
  // suppressed. This read authorizes no send: the next dispatch rechecks under
  // the full fence using the new contact snapshot.
  return (await activeSeatContactChanged(db, { shop, trip, booking, person }))
    ? "stale"
    : "skipped";
}

async function activeSeatContactChanged(
  db: AppDb,
  input: {
    shop: typeof shops.$inferSelect;
    trip: typeof tripsWithDeleted.$inferSelect;
    booking: typeof bookings.$inferSelect;
    person: typeof peopleWithRemoved.$inferSelect;
  },
): Promise<boolean> {
  const [current] = await db
    .select({
      personId: people.id,
      email: bookingAddress(people),
      phone: people.phone,
      anonymizedAt: people.anonymizedAt,
      mergedIntoPersonId: people.mergedIntoPersonId,
      tripId: bookings.tripId,
      status: bookings.status,
    })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, input.shop.id)))
    .where(and(eq(bookings.id, input.booking.id), eq(bookings.shopId, input.shop.id)))
    .limit(1);
  return Boolean(
    current &&
      current.personId === input.person.id &&
      current.tripId === input.trip.id &&
      seatIsHeld(current.status) &&
      !current.anonymizedAt &&
      !current.mergedIntoPersonId &&
      (current.email !== input.person.email || current.phone !== input.person.phone),
  );
}

async function tellSeatWithinFence(
  db: DbExecutor,
  input: {
    shop: typeof shops.$inferSelect;
    trip: typeof tripsWithDeleted.$inferSelect;
    booking: typeof bookings.$inferSelect;
    person: typeof peopleWithRemoved.$inferSelect;
    previousStartsAt: Date;
    meetingPoint: ReturnType<typeof meetingPointForMessage> | undefined;
    channels: SeatChannels;
    now: Date;
    seatMovedAt?: Date;
  },
): Promise<"told" | "failed"> {
  const {
    shop,
    trip,
    booking,
    person,
    previousStartsAt,
    meetingPoint,
    channels,
    now,
    seatMovedAt,
  } = input;
  const phone = smsRecipient(person.phone);
  // Nowhere to send it: recorded, and no readiness capability minted for a
  // link nobody will receive (the order `src/features/messages/reminders.ts` keeps).
  if (!person.email && !phone) {
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.id,
      kind: "trip_rescheduled",
      delivery: { status: "not_configured" },
    });
    return "failed";
  }
  const locale = recipientLocale(person.locale, shop.defaultLocale);
  // A STOP-listed phone-only seat mints nothing; the one-seat path
  // checks here what the whole-departure path checks in a batch.
  const refusedText =
    !person.email && Boolean(phone) && !channels.whatsApp && (await isSmsOptedOut(db, phone ?? ""));
  const capability =
    channels.origin && !refusedText
      ? await issueBookingCapability(db, {
          shopId: shop.id,
          bookingId: booking.id,
          purpose: "readiness",
          expectedPersonId: person.id,
          expectedTripId: trip.id,
          now,
          delivered: true,
        })
      : null;
  // The link is the booking's one live delivered link: a send
  // that did not go leaves it as it was, for the next send to carry.
  const settle = async (delivery: NotificationDelivery): Promise<"told" | "failed"> =>
    delivery.status === "sent" ? "told" : "failed";
  const readinessUrl = capability
    ? new URL(readinessLinkPath(capability.token), `${channels.origin}/`).toString()
    : undefined;
  const smsBody = rescheduledText({
    locale,
    shopName: shop.name,
    timezone: shop.timezone,
    trip,
    seatMoved: Boolean(seatMovedAt),
    // A save that moved only the meeting point says the place alone.
    timeMoved: previousStartsAt.getTime() !== trip.startsAt.getTime(),
    meetingPoint,
    readinessUrl,
  });
  const courtesy = phone
    ? {
        to: phone,
        body: smsBody,
        locale,
        shopName: shop.name,
      }
    : null;

  if (person.email) {
    const delivery = await sendAndRecordNotification(
      db,
      {
        kind: "trip_rescheduled",
        bookingId: booking.id,
        shopId: shop.id,
        to: person.email,
        locale,
        diverName: person.fullName,
        shopName: shop.name,
        tripTitle: trip.title,
        previousStartsAt,
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        timezone: shop.timezone,
        ...(trip.courseId ? {} : { dockCallMinutes: shop.dockCallMinutes }),
        ...(seatMovedAt ? { seatMovedAt } : {}),
        revision: trip.revision,
        meetingPointSnapshot: meetingPointForMessage(meetingPointOfRows(shop, trip)),
        ...(meetingPoint ? { meetingPoint } : {}),
        ...(readinessUrl ? { readinessUrl } : {}),
      },
      { provider: channels.emailProvider, signal: notificationProviderSignal() },
    );
    // The courtesy text rides a delivered email, as the reminders' does; its
    // own result is not recorded over the email's.
    if (delivery.status === "sent" && courtesy) {
      await sendCourtesyMessage(
        courtesy,
        {
          sms: channels.smsProvider,
          whatsapp: channels.whatsApp,
        },
        { signal: notificationProviderSignal() },
      );
    }
    return settle(delivery);
  } else if (courtesy) {
    const { delivery } = await sendCourtesyMessage(
      courtesy,
      {
        sms: channels.smsProvider,
        whatsapp: channels.whatsApp,
      },
      { signal: notificationProviderSignal() },
    );
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.id,
      kind: "trip_rescheduled",
      delivery,
    });
    return settle(delivery);
  }
  return settle({ status: "failed", retryable: false });
}
