import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { shops, trips } from "@/db/schema";
import type { ConditionsNoticePayload } from "@/lib/messages/held-sends";
import {
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { type DepartureCallChannels, departureCallTexter } from "./departure-call-texts";
import { liveTrip } from "./trips-live";
import { listTripDiverContacts } from "./trips-manifest";

export type ConditionsNoticeOutcome = { told: number; failed: number };

/**
 * **Tell every diver on the departure the crew's call** (notifications-01,
 * -11): the hold the crew published, or "we're going" when it lifts. Email in
 * the diver's own language, and a text to every phone, because a hold is
 * read on the morning of the dive. Re-checked here, at the end of the hold:
 * a call the crew reversed, or a departure that sailed or was cancelled
 * meanwhile, tells nobody.
 */
export async function sendConditionsNotices(
  db: AppDb,
  shopId: string,
  payload: ConditionsNoticePayload,
  options: { provider?: NotificationProvider; texts?: DepartureCallChannels } = {},
): Promise<ConditionsNoticeOutcome> {
  const outcome: ConditionsNoticeOutcome = { told: 0, failed: 0 };
  const [row] = await db
    .select({ trip: trips, shop: shops })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(and(eq(trips.id, payload.tripId), eq(trips.shopId, shopId), liveTrip()))
    .limit(1);
  const origin = publicAppUrl();
  if (!row || !origin) return outcome;
  const { trip, shop } = row;
  const stillTrue = payload.call === "hold" ? trip.conditionsHold : !trip.conditionsHold;
  if (!stillTrue || trip.status !== "scheduled" || hasSailed(trip.startsAt, nowDate())) {
    return outcome;
  }
  const tripUrl = new URL(publicTripPath(shop.slug, trip.id), `${origin}/`).toString();
  const calledAt = new Date(payload.calledAt);
  const text = await departureCallTexter(
    db,
    shop,
    trip.id,
    payload.call === "hold" ? "conditionsHold" : "going",
    options.texts,
  );
  for (const contact of await listTripDiverContacts(db, shopId, trip.id)) {
    const locale = recipientLocale(contact.locale, shop.defaultLocale);
    const facts = {
      seatId: contact.bookingId,
      tripId: trip.id,
      shopId,
      locale,
      diverName: contact.fullName,
      shopName: shop.name,
      tripTitle: trip.title,
      startsAt: trip.startsAt,
      timezone: shop.timezone,
      tripUrl,
    };
    const emailed = contact.email
      ? await sendNotification(
          db,
          payload.call === "hold"
            ? {
                ...facts,
                kind: "trip_conditions_hold",
                to: contact.email,
                conditionsSummary: trip.conditionsSummary,
                publishedAt: calledAt,
              }
            : { ...facts, kind: "trip_going", to: contact.email, clearedAt: calledAt },
          options.provider,
        )
      : null;
    const texted = await text({
      phone: contact.phone,
      locale,
      tripTitle: trip.title,
      startsAt: trip.startsAt,
      url: tripUrl,
    });
    if (emailed?.status === "sent" || texted?.delivery.status === "sent") outcome.told += 1;
    else if (emailed || texted) outcome.failed += 1;
  }
  return outcome;
}
