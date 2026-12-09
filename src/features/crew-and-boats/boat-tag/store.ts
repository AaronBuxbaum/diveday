import { and, eq, isNull } from "drizzle-orm";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { listUnaccountedForByTrip } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { boats, shops, trips } from "@/db/schema";
import { meetingWindowsByTrip, meetsOnShopDaySql } from "@/db/trips/trip-meeting-windows";
import { liveTrip } from "@/db/trips/trips";
import { listRollCallGaps } from "@/features/boarding/roll-call-gaps";
import { latestTripStagesByTrip } from "@/features/trips/trip-stages";
import { isStaff } from "@/lib/accounts/authz";
import { shopDayBounds } from "@/lib/time/zoned";
import { AT_SEA_STAGES, boatStageOf } from "@/lib/trips/trip-phase";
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
 * shop day: the shop's own calendar day, never the server's), by meeting day
 * so a course's day two counts. A departure someone may still be out from
 * wins over the clock: an after-dive count still open, a seat recorded not
 * back aboard, or an at-sea tap. Cancelled departures are not on the water,
 * so they are not opened.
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
  const day = shopDayBounds(input.now, boat.timezone);
  const today = await db
    .select({ id: trips.id, startsAt: trips.startsAt, endsAt: trips.endsAt })
    .from(trips)
    .where(
      and(
        liveTrip(),
        eq(trips.shopId, boat.shopId),
        eq(trips.boatId, boat.id),
        eq(trips.status, "scheduled"),
        meetsOnShopDaySql(day),
      ),
    );
  const ids = today.map((trip) => trip.id);
  const [windows, taps, unaccounted, gaps] = await Promise.all([
    meetingWindowsByTrip(db, today),
    latestTripStagesByTrip(db, boat.shopId, ids),
    listUnaccountedForByTrip(db, boat.shopId, ids),
    listRollCallGaps(db, boat.shopId, input.now, ids),
  ]);
  const openCount = new Set(
    gaps.filter((gap) => gap.diveNumber >= 1 && !gap.stale).map((gap) => gap.tripId),
  );
  const departures = today.map((trip) => {
    const shown = boatStageOf({
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      now: input.now,
      timeZone: boat.timezone,
      stage: taps.get(trip.id) ?? null,
      cancelled: false,
      meetingWindows: windows.get(trip.id),
    });
    const meeting = windows
      .get(trip.id)
      ?.find((window) => window.startsAt >= day.from && window.startsAt < day.to);
    return {
      id: trip.id,
      startsAt: meeting?.startsAt ?? trip.startsAt,
      endsAt: meeting?.endsAt ?? trip.endsAt,
      stillOut:
        openCount.has(trip.id) ||
        (unaccounted.get(trip.id)?.size ?? 0) > 0 ||
        (shown !== null && AT_SEA_STAGES.has(shown.stage)),
    };
  });
  const picked = pickBoatDeparture(departures, input.now);
  return picked
    ? { kind: "departure", shopSlug: boat.shopSlug, tripId: picked.id }
    : { kind: "none_today", shopSlug: boat.shopSlug, boatName: boat.name };
}
