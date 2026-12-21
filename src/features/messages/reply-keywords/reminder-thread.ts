import { and, desc, eq, gte, isNull, lte, or } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import type { inboundMessages } from "@/db/schema/index";
import { bookings, notificationDeliveries, people } from "@/db/schema/index";
import { TRIP_REMINDER_CADENCES } from "@/lib/messages/reminders";
import { HOUR_MS } from "@/lib/time/clock";

/** The departure the last reminder texted to this phone was about; null when two went at once. */
export async function tripLastRemindedByText(
  db: AppDb,
  shopId: string,
  message: Pick<typeof inboundMessages.$inferSelect, "personId" | "fromAddress" | "receivedAt">,
): Promise<string | null> {
  if (!message.personId) return null;
  const withinLeadWindow = TRIP_REMINDER_CADENCES.map(({ kind, hoursBefore }) =>
    and(
      eq(notificationDeliveries.kind, kind),
      gte(
        notificationDeliveries.attemptedAt,
        new Date(message.receivedAt.getTime() - hoursBefore * HOUR_MS),
      ),
    ),
  );
  const [latest, before] = await db
    .select({ tripId: bookings.tripId, sentAt: notificationDeliveries.attemptedAt })
    .from(notificationDeliveries)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, notificationDeliveries.bookingId),
        eq(bookings.shopId, notificationDeliveries.shopId),
      ),
    )
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, bookings.shopId)))
    .where(
      and(
        eq(notificationDeliveries.shopId, shopId),
        eq(notificationDeliveries.channel, "sms"),
        eq(notificationDeliveries.status, "sent"),
        isNull(notificationDeliveries.supersededAt),
        lte(notificationDeliveries.attemptedAt, message.receivedAt),
        or(...withinLeadWindow),
        or(eq(people.id, message.personId), eq(people.phone, message.fromAddress)),
      ),
    )
    .groupBy(bookings.tripId, notificationDeliveries.attemptedAt)
    .orderBy(desc(notificationDeliveries.attemptedAt), bookings.tripId)
    .limit(2);
  if (!latest) return null;
  return before?.sentAt.getTime() === latest.sentAt.getTime() ? null : latest.tripId;
}
