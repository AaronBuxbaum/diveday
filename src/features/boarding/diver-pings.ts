import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { pushTripAlert } from "@/db/messages/push-subscriptions";
import { bookings, peopleWithRemoved, shops, trips } from "@/db/schema";
import { liveTrip } from "@/db/trips/trips";
import { diverPingPush } from "@/lib/messages/notifications";
import { shopPath } from "@/lib/platform/staff-notices";

type HelpKind = "carry_gear" | "first_timer" | "find_group";

/**
 * **A diver who needs the crew pings the crew** (ADR
 * 20261204-staff-alerts-follow-the-person): "Ana is running late", "Ana asked
 * for help finding the group", pushed to the departure's followers the moment
 * the diver says it, so a nervous first-timer is not waiting on someone
 * glancing at Today. Best-effort: a push service that is down never fails the
 * diver's tap.
 */
export async function pingCrewAboutDiver(
  db: AppDb,
  input: { shopId: string; bookingId: string } & (
    | { about: "late" }
    | { about: "help"; help: HelpKind }
  ),
): Promise<number> {
  try {
    const [seat] = await db
      .select({
        tripId: trips.id,
        title: trips.title,
        name: peopleWithRemoved.fullName,
        slug: shops.slug,
      })
      .from(bookings)
      .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, bookings.shopId)))
      .innerJoin(
        peopleWithRemoved,
        and(
          eq(peopleWithRemoved.id, bookings.personId),
          eq(peopleWithRemoved.shopId, bookings.shopId),
        ),
      )
      .innerJoin(shops, eq(shops.id, bookings.shopId))
      .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId), liveTrip()))
      .limit(1);
    if (!seat) return 0;
    const facts = { name: seat.name, title: seat.title };
    return await pushTripAlert(db, input.shopId, seat.tripId, {
      url: shopPath(seat.slug, "trips", seat.tripId, "manifest"),
      words: (locale) =>
        input.about === "late"
          ? diverPingPush(locale, { ...facts, about: "late" })
          : diverPingPush(locale, { ...facts, about: "help", help: input.help }),
    });
  } catch {
    return 0;
  }
}
