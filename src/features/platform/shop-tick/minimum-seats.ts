import type { AppDb } from "@/db/client";
import { recordNotificationDelivery, sendAndRecordNotification } from "@/db/messages/notifications";
import {
  refundBookingsForShopCancelledTrip,
  shopCancellationPaymentStory,
} from "@/db/money/refunds";
import { type DepartureCallChannels, departureCallTexter } from "@/db/trips/departure-call-texts";
import { cancelDeparturesBelowMinimum, listMinimumNotMetRecipients } from "@/db/trips/trips";
import {
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

export type MinimumSeatsSweepSummary = {
  considered: number;
  cancelled: number;
  /** Never silently capped. */
  deferred: number;
  notified: number;
  unreachable: number;
  refunded: number;
  /** A staff queue, never silence. */
  refundsOwed: number;
};

/** At each departure's printed decision moment (ADR 20260813-minimum-head-count-departures), cancel, refund and tell its divers. Idempotent: cancelling requires `scheduled`, and reinstating clears the minimum, so the shop has the last word. */
export async function sweepMinimumSeats(
  db: AppDb,
  now: Date,
  options: { provider?: NotificationProvider; texts?: DepartureCallChannels } = {},
): Promise<MinimumSeatsSweepSummary> {
  const sweep = await cancelDeparturesBelowMinimum(db, { now });
  const origin = publicAppUrl();
  const summary: MinimumSeatsSweepSummary = {
    considered: sweep.considered,
    cancelled: sweep.cancelled.length,
    deferred: sweep.deferred,
    notified: 0,
    unreachable: 0,
    refunded: 0,
    refundsOwed: 0,
  };

  for (const departure of sweep.cancelled) {
    // Every active seat is refunded, reachable or not (ADR 20260813-shop-cancellation-refunds-itself).
    const refunds = await refundBookingsForShopCancelledTrip(db, {
      shopId: departure.shopId,
      tripId: departure.tripId,
    });
    for (const outcome of refunds.values()) {
      if (outcome.status === "refunded") summary.refunded += 1;
      else if (outcome.status !== "unpaid") summary.refundsOwed += 1;
    }
    const recipients = await listMinimumNotMetRecipients(db, departure.shopId, departure.tripId);
    if (!origin) {
      // No public origin: every seat is recorded untold.
      for (const recipient of recipients) {
        await recordNotificationDelivery(db, {
          shopId: departure.shopId,
          bookingId: recipient.bookingId,
          kind: "trip_minimum_not_met",
          delivery: { status: "not_configured" },
        });
        summary.unreachable += 1;
      }
      continue;
    }
    const scheduleUrl = new URL(publicSchedulePath(departure.shopSlug), `${origin}/`).toString();
    // Email is not read before the drive to the dock, so a phone is texted too.
    const text = await departureCallTexter(
      db,
      { id: departure.shopId, name: departure.shopName, timezone: departure.shopTimezone },
      departure.tripId,
      "minimumNotMet",
      options.texts,
    );
    for (const recipient of recipients) {
      const locale = recipientLocale(recipient.personLocale, departure.shopDefaultLocale);
      const texted = await text({
        phone: recipient.phone,
        locale,
        tripTitle: departure.title,
        startsAt: departure.startsAt,
        url: scheduleUrl,
      });
      if (texted && texted.delivery.status !== "not_configured") {
        await recordNotificationDelivery(db, {
          shopId: departure.shopId,
          bookingId: recipient.bookingId,
          kind: "trip_minimum_not_met",
          channel: texted.channel,
          delivery: texted.delivery,
        });
      }
      // A name-only walk-in, recorded so the shop sees who was not emailed.
      if (!recipient.email) {
        await recordNotificationDelivery(db, {
          shopId: departure.shopId,
          bookingId: recipient.bookingId,
          kind: "trip_minimum_not_met",
          delivery: { status: "not_configured" },
        });
        if (texted?.delivery.status === "sent") summary.notified += 1;
        else summary.unreachable += 1;
        continue;
      }
      // The one send door: bounced and rehearsal sends are held; a throttled one queues for the daily drain, as a cancellation is exempt from quiet hours.
      const delivery = await sendAndRecordNotification(
        db,
        {
          kind: "trip_minimum_not_met",
          tripId: departure.tripId,
          bookingId: recipient.bookingId,
          shopId: departure.shopId,
          to: recipient.email,
          locale,
          diverName: recipient.fullName,
          shopName: departure.shopName,
          tripTitle: departure.title,
          startsAt: departure.startsAt,
          timezone: departure.shopTimezone,
          minimumBookings: departure.minimum,
          bookedCount: departure.booked,
          paymentStory: shopCancellationPaymentStory(
            refunds.get(recipient.bookingId) ?? { status: "unpaid" },
          ),
          scheduleUrl,
        },
        { provider: options.provider },
      );
      if (delivery.status === "sent" || texted?.delivery.status === "sent") summary.notified += 1;
      else summary.unreachable += 1;
    }
  }
  return summary;
}
