import { and, eq, gte, isNull, lt } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/authz";
import type { AppDb } from "@/db/client";
import { boats, shops, trips } from "@/db/schema";
import { liveTrip } from "@/db/trips";
import { isStaff } from "@/lib/authz";
import { shopDayBounds } from "@/lib/zoned";
import { pickBoatDeparture } from "./rules";

/** What a tapped tag leads to, for one signed-in person. */
export type BoatTagLanding =
  /** No live boat by that id (sold and deleted, or never ours). */
  | { kind: "unknown" }
  /** Signed in, but not live staff of the boat's shop: told nothing about its day. */
  | { kind: "not_crew" }
  | { kind: "departure"; shopSlug: string; tripId: string }
  | { kind: "none_today"; shopSlug: string; boatName: string };

/**
 * Where a boat's tag sends this person today (ADR 20260804-day-closeout's
 * shop day: the shop's own calendar day, never the server's). Cancelled
 * departures are not on the water, so they are not opened.
 */
export async function boatTagLanding(
  db: AppDb,
  input: { boatId: string; personId: string; now: Date },
): Promise<BoatTagLanding> {
  const [boat] = await db
    .select({
      id: boats.id,
      name: boats.name,
      shopId: boats.shopId,
      shopSlug: shops.slug,
      timezone: shops.timezone,
    })
    .from(boats)
    .innerJoin(shops, eq(shops.id, boats.shopId))
    .where(and(eq(boats.id, input.boatId), isNull(boats.deletedAt)))
    .limit(1);
  if (!boat) return { kind: "unknown" };
  const roles = await loadActiveStaffRoles(db, boat.shopId, input.personId);
  if (!isStaff(roles ?? undefined)) return { kind: "not_crew" };
  const { from, to } = shopDayBounds(input.now, boat.timezone);
  const today = await db
    .select({ id: trips.id, startsAt: trips.startsAt, endsAt: trips.endsAt })
    .from(trips)
    .where(
      and(
        liveTrip(),
        eq(trips.shopId, boat.shopId),
        eq(trips.boatId, boat.id),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, from),
        lt(trips.startsAt, to),
      ),
    );
  const picked = pickBoatDeparture(today, input.now);
  return picked
    ? { kind: "departure", shopSlug: boat.shopSlug, tripId: picked.id }
    : { kind: "none_today", shopSlug: boat.shopSlug, boatName: boat.name };
}
