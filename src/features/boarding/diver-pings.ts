import { and, eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { pushTripAlert } from "@/db/messages/push-subscriptions";
import type { TripHelpRequestKind } from "@/db/schema";
import { bookings, includingRemoved, peopleWithRemoved, shops, trips } from "@/db/schema";
import { diverPingPush } from "@/lib/messages/notifications";
import { shopPath } from "@/lib/platform/staff-notices";

type HelpKind = TripHelpRequestKind;

/**
 * A diver's "running late" or "need help" pushed to the departure's followers (ADR 20261204-staff-alerts-follow-the-person).
 * Best-effort: a down push service never fails the diver's tap.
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
        includingRemoved(peopleWithRemoved),
        and(
          eq(peopleWithRemoved.id, bookings.personId),
          eq(peopleWithRemoved.shopId, bookings.shopId),
        ),
      )
      .innerJoin(shops, eq(shops.id, bookings.shopId))
      .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)))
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
