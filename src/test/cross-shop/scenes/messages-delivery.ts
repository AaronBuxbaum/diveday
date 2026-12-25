import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { executeHeldSend, holdSend } from "@/db/messages/held-sends";
import {
  applyProviderEmailEvent,
  bookingConfirmationMailState,
  listNotificationDeliveryIssues,
} from "@/db/messages/notification-deliveries";
import { sendStaffSeatingConfirmation } from "@/db/messages/notifications/confirmations";
import { recordNotificationDelivery } from "@/db/messages/notifications/delivery";
import { sendNotification, sendNotificationBatch } from "@/db/messages/notifications/send";
import { rearmTripReminders } from "@/db/messages/reminder-rearm";
import { textsFor, textsWithheld } from "@/db/messages/text-door";
import { type Shop, shops } from "@/db/schema";
import { fakeEmail } from "@/test/fakes";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, read, type Scene, scene } from "../scene";

async function deliveries(db: AppDb, a: ShopA) {
  const diver = await insertPerson(db, a.shopId, {
    fullName: "Delivery Diver",
    email: "delivery.diver@example.com",
  });
  const trip = await insertTrip(db, a.shopId, { title: "Delivery reef", startsAt: a.startsAt });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  const seat = { shopId: a.shopId, bookingId: booking.id };
  await recordNotificationDelivery(db, {
    ...seat,
    kind: "booking_confirmation",
    delivery: { status: "sent", providerMessageId: "em_swept_confirmation" },
  });
  await recordNotificationDelivery(db, {
    ...seat,
    kind: "trip_reminder_7d",
    delivery: { status: "sent", providerMessageId: "em_swept_reminder" },
  });
  await recordNotificationDelivery(db, {
    ...seat,
    kind: "trip_reminder_24h",
    delivery: { status: "failed", retryable: false },
  });
  return { tripId: trip.id, bookingId: booking.id };
}

const reply = (shopId: string) => ({
  kind: "staff_reply" as const,
  replyId: "6b8f7b0e-3a53-4b4e-9d0e-2f4f7f0c9a11",
  shopId,
  to: "delivery.diver@example.com",
  locale: "en-US" as const,
  shopName: "Swept Reef",
  subject: "Your question",
  body: "See you at the dock.",
});

const confirmation = (shop: Shop, bookingId: string, now: Date) => ({
  kind: "booking_confirmation" as const,
  bookingId,
  shopId: shop.id,
  to: "delivery.diver@example.com",
  locale: "en-US" as const,
  diverName: "Delivery Diver",
  shopName: shop.name,
  tripTitle: "Delivery reef",
  startsAt: now,
  endsAt: now,
  timezone: shop.timezone,
});

const unreachable = () =>
  fakeEmail({ status: "failed", retryable: true, errorCode: "provider_error" }).provider;

export const MESSAGES_DELIVERY_SCENES: readonly Scene[] = [
  scene(deliveries, ({ shopId, shop, now }, sent) => [
    call(listNotificationDeliveryIssues, shopId),
    call(bookingConfirmationMailState, shopId, sent.bookingId),
    call(rearmTripReminders, { shopId, tripId: sent.tripId }),
    call(applyProviderEmailEvent, {
      shopId,
      providerMessageId: "em_swept_confirmation",
      status: "bounced",
      detail: null,
      occurredAt: now,
    }),
    call(recordNotificationDelivery, {
      shopId,
      bookingId: sent.bookingId,
      kind: "trip_recap",
      delivery: { status: "sent", providerMessageId: "em_swept_recap" },
    }),
    call(sendStaffSeatingConfirmation, shopId, sent.bookingId, {
      signStep: null,
      provider: fakeEmail().provider,
    }),
    call(sendNotification, reply(shopId), unreachable()),
    call(sendNotificationBatch, [reply(shopId)], unreachable()),
    call(sendNotification, confirmation(shop, sent.bookingId, now), unreachable()),
    call(sendNotificationBatch, [confirmation(shop, sent.bookingId, now)], unreachable()),
  ]),
  scene(
    async (db, a) => {
      const sent = await deliveries(db, a);
      const payload = { kind: "departure_note" as const, tripId: sent.tripId, body: "Dock at 7." };
      const held = await holdSend(db, {
        shopId: a.shopId,
        payload,
        actorPersonId: a.staffId,
        now: a.now,
      });
      return { ...sent, payload, held };
    },
    ({ shopId, staffId }, sent) => [
      call(holdSend, { shopId, payload: sent.payload, actorPersonId: staffId }),
      call(executeHeldSend, {
        id: sent.held.id,
        shopId,
        kind: "departure_note",
        payload: sent.payload,
        actorPersonId: staffId,
        runAt: sent.held.runAt,
      }),
    ],
  ),
  scene(
    (db, _, b) => db.update(shops).set({ isDemo: false }).where(eq(shops.id, b.shopId)),
    ({ shopId }) => [
      call(textsWithheld, shopId),
      read(textsFor, [shopId], (texts) => texts.mayNotReach("+13055550177")),
    ],
  ),
];
