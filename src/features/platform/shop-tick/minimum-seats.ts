import type { AppDb } from "@/db/client";
import { recordNotificationDelivery, sendAndRecordNotification } from "@/db/messages/notifications";
import {
  refundBookingsForShopCancelledTrip,
  shopCancellationPaymentStory,
} from "@/db/money/refunds";
import { type DepartureCallChannels, departureCallTexter } from "@/db/trips/departure-call-texts";
import {
  cancelDeparturesBelowMinimum,
  listMinimumNotMetRecipients,
  listUntoldMinimumCallOffs,
  type SweptDeparture,
} from "@/db/trips/trips";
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

type SweepOptions = { provider?: NotificationProvider; texts?: DepartureCallChannels };

/** At each departure's printed decision moment (ADR 20260813-minimum-head-count-departures), cancel, refund and tell its divers. Idempotent: cancelling requires `scheduled`, reinstating clears the minimum, and each pass tells whoever is still untold, so one that dies part way is finished by the next. */
export async function sweepMinimumSeats(
  db: AppDb,
  now: Date,
  options: SweepOptions = {},
): Promise<MinimumSeatsSweepSummary> {
  const sweep = await cancelDeparturesBelowMinimum(db, { now });
  const summary: MinimumSeatsSweepSummary = {
    considered: sweep.considered,
    cancelled: sweep.cancelled.length,
    deferred: sweep.deferred,
    notified: 0,
    unreachable: 0,
    refunded: 0,
    refundsOwed: 0,
  };

  const failures: unknown[] = [];
  const settling = new Map(sweep.cancelled.map((departure) => [departure.tripId, departure]));
  for (const departure of await listUntoldMinimumCallOffs(db, { now })) {
    settling.set(departure.tripId, departure);
  }
  for (const departure of settling.values()) {
    try {
      await settleCallOff(db, departure, summary, options);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, "minimum_seats_unfinished");
  return summary;
}

async function settleCallOff(
  db: AppDb,
  departure: SweptDeparture,
  summary: MinimumSeatsSweepSummary,
  options: SweepOptions,
) {
  // Every active seat is refunded, so a boat with nobody to tell is settled too (ADR 20260813-shop-cancellation-refunds-itself).
  const refunds = await refundBookingsForShopCancelledTrip(db, {
    shopId: departure.shopId,
    tripId: departure.tripId,
  });
  for (const outcome of refunds.values()) {
    if (outcome.status === "refunded") summary.refunded += 1;
    else if (shopCancellationPaymentStory(outcome) === "refund_owed") summary.refundsOwed += 1;
  }
  const recipients = await listMinimumNotMetRecipients(db, departure.shopId, departure.tripId);
  const scheduleUrl = new URL(
    publicSchedulePath(departure.shopSlug),
    `${publicAppUrl()}/`,
  ).toString();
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
    const texted = recipient.texted
      ? null
      : await text({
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
