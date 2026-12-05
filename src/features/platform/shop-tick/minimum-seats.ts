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
  /** Departures past their moment that this pass left for the next: never silently capped. */
  deferred: number;
  notified: number;
  unreachable: number;
  refunded: number;
  /** Captured money this pass could not reverse: a staff queue, never silence. */
  refundsOwed: number;
};

/**
 * **Make the call on every departure that named a minimum head count** and has
 * reached the moment it said it would decide (ADR
 * 20260813-minimum-head-count-departures), then refund and tell its divers.
 *
 * Idempotent by construction. Cancelling is conditional on the departure still
 * being `scheduled`, and reinstating one clears its minimum
 * (`clearMinimumSeats`), so a trip a human has put back is never taken away
 * again by the next tick: the shop always gets the last word.
 */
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
    // The money half of the same promise. A diver who paid a full fare for a
    // departure a machine cancelled at 4 AM must not be holding a captured
    // charge when they read the mail, and the refund runs over every active
    // seat, not just the reachable ones, so a walk-in with no address gets
    // their money back too (ADR 20260813-shop-cancellation-refunds-itself).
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
      // No public origin, no link to send: every seat is recorded untold.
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
    // The "wake me" message (notifications-01): the boat is not sailing, and an
    // email is not read before the drive to the dock, so a phone is texted too.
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
      // No email on file is not a failure to retry: it is a walk-in the shop
      // seated on a name alone. Recorded so a shop can see who was *not*
      // emailed, which is the whole reason this channel is tracked per booking.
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
      // Through the one send door (notifications-13): a bounced address and a
      // rehearsal are held, and a throttled send is queued for the daily
      // drain, which a cancellation may use: it is exempt from quiet hours,
      // and no hourly pass would ever re-tell a departure already cancelled.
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
