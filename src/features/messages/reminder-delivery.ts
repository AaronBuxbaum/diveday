import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { issueBookingCapabilities } from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordNotificationDelivery, sendNotification } from "@/db/messages/notifications";
import { optedOutPhones, stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import {
  correctFlySafeForBooking,
  deliveryCarriesFigure,
  discardRefusedFlySafeExposure,
  prepareFlySafeExposure,
  rememberFlySafeTold,
} from "@/db/safety/fly-safe-correction";
import { type ReminderLink, ReminderLinks } from "@/features/messages/reminder-links";
import { readinessLinkPath, seatAddressIsLeadTyped } from "@/lib/bookings/booking-capabilities";
import {
  type CourtesyProvider,
  type CourtesyResult,
  type Notification,
  type NotificationDelivery,
  type NotificationProvider,
  notificationProviderSignal,
  type SmsProvider,
  sendCourtesyMessage,
  smsRecipient,
} from "@/lib/messages/notifications";
import type { ReminderKind } from "@/lib/messages/reminders";
import { log } from "@/lib/platform/log";
import type { ReminderRunSummary } from "./reminders";

export type EmailReminderWork = {
  bookingId: string;
  personId: string;
  tripId: string;
  email: string;
  shopId: string;
  shopName: string;
  kind: ReminderKind;
  phone: string | null;
  smsBody: string;
  /** The diver's language: the text's STOP line is worded in it. */
  locale: string;
  whatsAppBody: string;
  notification: Notification;
};

export type SmsReminderWork = {
  /** The email went and was refused for good: the text stands in for it (notifications-03). */
  standsInForEmail?: boolean;
  bookingId: string;
  personId: string;
  tripId: string;
  email: string | null;
  shopId: string;
  shopName: string;
  kind: ReminderKind;
  phone: string;
  smsBody: string;
  locale: string;
  whatsAppBody: string;
};

/**
 * The trip-prep link each sending reminder carries, by booking id, carried by
 * both the email's button and the text. Minted
 * in one insert per shop for exactly the reminders that earn their send and
 * have a channel to carry it: the send loop
 * used to mint one capability per reminder, three statements each, between
 * its sends. Empty with no public origin configured.
 */
export async function mintReminderLinks(
  db: AppDb,
  origin: string | null,
  seats: ReadonlyArray<{
    row: {
      shop: { id: string };
      booking: { id: string; contactTypedByLeadAt: Date | null; claimedAt: Date | null };
      trip: { id: string };
      person: { id: string; email: string | null; phone: string | null };
    };
  }>,
  now: Date,
  whatsAppShopIds: ReadonlyMap<string, unknown>,
): Promise<ReminderLinks> {
  const links = new Map<string, ReminderLink>();
  const suppressed = new Set<string>();
  if (!origin) return new ReminderLinks(links);
  // A phone-only diver on the STOP list, at a shop with no WhatsApp of its own,
  // is refused by the SMS wrapper: no link is minted for a text that cannot go
  //. One read for the pass.
  const stopped = await optedOutPhones(
    db,
    seats.flatMap(({ row: { person } }) => {
      const phone = person.email ? null : smsRecipient(person.phone);
      return phone ? [phone] : [];
    }),
  );
  const byShop = new Map<string, Array<{ bookingId: string; personId: string; tripId: string }>>();
  for (const {
    row: { shop, booking, person, trip },
  } of seats) {
    // Only a seat the send loop can reach: a diver with no email and no
    // textable phone gets a `not_configured` row, not a live token.
    const phone = smsRecipient(person.phone);
    if (!person.email && !phone) continue;
    if (!person.email && phone && stopped.has(phone) && !whatsAppShopIds.has(shop.id)) continue;
    // A minor's seat whose address the party's lead typed is reminded with
    // no link: that inbox cannot prove a guardian.
    if (seatAddressIsLeadTyped(booking)) continue;
    byShop.set(shop.id, [
      ...(byShop.get(shop.id) ?? []),
      { bookingId: booking.id, personId: person.id, tripId: trip.id },
    ]);
  }
  for (const [shopId, expectedRows] of byShop) {
    const bookingIds = expectedRows.map(({ bookingId }) => bookingId);
    const issued = await issueBookingCapabilities(db, {
      shopId,
      bookingIds,
      expectedPersonIds: new Map(
        expectedRows.map(({ bookingId, personId }) => [bookingId, personId]),
      ),
      expectedTripIds: new Map(expectedRows.map(({ bookingId, tripId }) => [bookingId, tripId])),
      purpose: "readiness",
      now,
      delivered: true,
    });
    for (const bookingId of bookingIds) {
      if (!issued.has(bookingId)) suppressed.add(bookingId);
    }
    for (const [bookingId, { token }] of issued) {
      links.set(bookingId, {
        shopId,
        token,
        url: new URL(readinessLinkPath(token), `${origin}/`).toString(),
      });
    }
  }
  return new ReminderLinks(links, suppressed);
}

/**
 * One reminder email's outcome, recorded; and when it went out (or was queued
 * to) carrying the fly-safe line, the figure the seat now holds, so marking the departure as
 * decompression diving later can correct it.
 */
async function settleReminderEmail(
  db: AppDb,
  work: { shopId: string; bookingId: string; kind: ReminderKind; notification: Notification },
  delivery: Parameters<typeof recordNotificationDelivery>[1]["delivery"],
  options: { now: Date; emailProvider: NotificationProvider },
): Promise<void> {
  if (delivery.status === "not_configured" || (delivery.status === "failed" && !delivery.retryable))
    await discardRefusedFlySafeExposure(db, work.notification);
  else await rememberFlySafeTold(db, { ...work, delivery });
  if (
    work.notification.kind !== "trip_reminder_24h" ||
    work.notification.flySafeHours === undefined ||
    !deliveryCarriesFigure(delivery)
  )
    return;
  const correction = await correctFlySafeForBooking(db, { ...work, ...options });
  if (correction.unreached.length > 0) {
    log("reminder.fly_safe_correction_unreached", "error", {
      shopId: work.shopId,
      bookingId: work.bookingId,
      count: correction.unreached.length,
    });
  }
}

async function sendPreparedReminderBatch(
  db: AppDb,
  work: Array<{
    bookingId: string;
    personId: string;
    tripId: string;
    email: string;
    shopId: string;
    kind: ReminderKind;
    notification: Notification;
  }>,
  provider: NotificationProvider,
  options: { now: Date; emailProvider: NotificationProvider },
): Promise<Array<{ delivery: NotificationDelivery; notification: Notification } | null>> {
  const results: Array<{ delivery: NotificationDelivery; notification: Notification } | null> = [];
  for (const entry of work) {
    const preparedNotification = await prepareFlySafeExposure(db, entry.notification);
    const result = await withErasureCoordinatedBookingSend(
      db,
      {
        shopId: entry.shopId,
        bookingId: entry.bookingId,
        expectedPersonId: entry.personId,
        expectedTripId: entry.tripId,
        expectedEmail: entry.email,
      },
      async (tx) => {
        const delivery = await sendNotification(tx, preparedNotification, provider, {
          signal: notificationProviderSignal(),
        });
        return { delivery, notification: preparedNotification };
      },
    );
    if (result) {
      const tracked = await withErasureCoordinatedBookingSend(
        db,
        {
          shopId: entry.shopId,
          bookingId: entry.bookingId,
          expectedPersonId: entry.personId,
          expectedTripId: entry.tripId,
          expectedEmail: entry.email,
        },
        (tx) =>
          recordNotificationDelivery(tx, {
            shopId: entry.shopId,
            bookingId: entry.bookingId,
            kind: entry.kind,
            delivery: result.delivery,
          }),
      );
      if (tracked)
        await settleReminderEmail(
          db,
          { ...entry, notification: result.notification },
          result.delivery,
          options,
        );
      else if (
        result.notification.kind === "trip_reminder_24h" &&
        deliveryCarriesFigure(result.delivery)
      ) {
        // The provider ran, but the booking no longer has this reminder's
        // identity/trip. Clear the old exposure rather than associating the
        // departed itinerary with its new subject.
        await rememberFlySafeTold(db, {
          ...entry,
          notification: result.notification,
          delivery: result.delivery,
        });
      }
    }
    results.push(result);
  }
  return results;
}

export async function deliverReminderChannels(
  db: AppDb,
  input: {
    emailWork: EmailReminderWork[];
    smsWork: SmsReminderWork[];
    emailProvider: NotificationProvider;
    smsProvider: SmsProvider;
    whatsAppProviders: Map<string, CourtesyProvider>;
    now: Date;
    links: Awaited<ReturnType<typeof mintReminderLinks>>;
    summary: ReminderRunSummary;
  },
): Promise<void> {
  const emailDeliveries = await sendPreparedReminderBatch(
    db,
    input.emailWork,
    input.emailProvider,
    {
      now: input.now,
      emailProvider: input.emailProvider,
    },
  );
  for (let index = 0; index < input.emailWork.length; index += 1) {
    const work = input.emailWork[index];
    const result = emailDeliveries[index];
    if (!result) {
      input.summary.skipped += 1;
      continue;
    }
    const { delivery } = result;
    work.notification = result.notification;
    // **A dead address does not silence the phone** (notifications-03). An
    // email that bounced for good, or was refused outright, will not go on
    // the next pass either, so the text becomes the tracked channel: its
    // `sent` row is what stops the hourly pass. A throttle is not dead: the
    // next pass retries the email itself.
    if (delivery.status === "failed" && !delivery.retryable && work.phone) {
      input.smsWork.push({ ...work, phone: work.phone, standsInForEmail: true });
      continue;
    }
    if (delivery.status === "sent" && work.phone) {
      const phone = work.phone;
      await withErasureCoordinatedBookingSend(
        db,
        {
          shopId: work.shopId,
          bookingId: work.bookingId,
          expectedPersonId: work.personId,
          expectedTripId: work.tripId,
          expectedEmail: work.email,
          expectedPhone: phone,
        },
        async (tx) => {
          const courtesy = await sendCourtesyMessage(
            {
              to: phone,
              body: work.smsBody,
              locale: work.locale,
              whatsAppBody: work.whatsAppBody,
              shopName: work.shopName,
            },
            {
              sms: stopListedSmsProvider(tx, input.smsProvider),
              whatsapp: input.whatsAppProviders.get(work.shopId) ?? null,
            },
            { signal: notificationProviderSignal() },
          );
          await recordCourtesyText(tx, work, courtesy);
        },
      );
    }
    input.links.settle(input.summary, work.bookingId, delivery);
  }

  for (const work of input.smsWork) {
    const sent = await withErasureCoordinatedBookingSend(
      db,
      {
        shopId: work.shopId,
        bookingId: work.bookingId,
        expectedPersonId: work.personId,
        expectedTripId: work.tripId,
        expectedEmail: work.email,
        expectedPhone: work.phone,
      },
      async (tx) => {
        const result = await sendCourtesyMessage(
          {
            to: work.phone,
            body: work.smsBody,
            locale: work.locale,
            whatsAppBody: work.whatsAppBody,
            shopName: work.shopName,
          },
          {
            sms: stopListedSmsProvider(tx, input.smsProvider),
            whatsapp: input.whatsAppProviders.get(work.shopId) ?? null,
          },
          { signal: notificationProviderSignal() },
        );
        return result;
      },
    );
    if (!sent) {
      input.summary.skipped += 1;
      continue;
    }
    const { delivery, channel } = sent;
    // A stand-in text that could not go adds nothing to the email's own
    // refused row, which is what Today shows (notifications-03).
    if (work.standsInForEmail && delivery.status === "not_configured") {
      input.links.settle(input.summary, work.bookingId, delivery);
      continue;
    }
    await withErasureCoordinatedBookingSend(
      db,
      {
        shopId: work.shopId,
        bookingId: work.bookingId,
        expectedPersonId: work.personId,
        expectedTripId: work.tripId,
        expectedEmail: work.email,
        expectedPhone: work.phone,
      },
      (tx) =>
        recordNotificationDelivery(tx, {
          shopId: work.shopId,
          bookingId: work.bookingId,
          kind: work.kind,
          channel,
          delivery,
        }),
    );
    input.links.settle(input.summary, work.bookingId, delivery);
  }
}

/**
 * A courtesy text beside a sent email gets a delivery row of its own
 * (notifications-14), so its SMS receipt has a message id to land on and the
 * diver file shows both channels. `not_configured` is the platform with texts
 * off, not news about this diver, and writes nothing.
 */
async function recordCourtesyText(
  db: DbExecutor,
  work: { shopId: string; bookingId: string; kind: ReminderKind },
  courtesy: CourtesyResult,
): Promise<void> {
  if (courtesy.delivery.status === "not_configured") return;
  await recordNotificationDelivery(db, {
    shopId: work.shopId,
    bookingId: work.bookingId,
    kind: work.kind,
    channel: courtesy.channel,
    delivery: courtesy.delivery,
  });
}
