import { tripRequirementSummaries } from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { pagedUpcomingTripsWithCounts, tripDiveSiteSummaries } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { type AvailabilityTripInput, availabilityWindow } from "./rules";

/** A runaway-seed cap; an hourly boat for fourteen days is 168. */
const AVAILABILITY_TRIP_LIMIT = 200;

/**
 * The public schedule page's own reads (`pagedUpcomingTripsWithCounts`), so an agent is never told about a departure the page would not show.
 * `monthStart: now` drops the page's grace hour: a seat on a boat already at the dock is not one an agent can sell.
 */
export async function publicAvailabilityTrips(
  db: AppDb,
  shop: { id: string; timezone: string },
  now: Date = nowDate(),
): Promise<AvailabilityTripInput[]> {
  const window = availabilityWindow(now, shop.timezone);
  const { trips } = await pagedUpcomingTripsWithCounts(db, shop.id, {
    now,
    monthStart: window.from,
    monthEnd: window.to,
    hasSpace: true,
    publicOnly: true,
    limit: AVAILABILITY_TRIP_LIMIT,
  });
  const ids = trips.map((trip) => trip.id);
  const [sitesByTrip, requirementsByTrip] = await Promise.all([
    tripDiveSiteSummaries(db, shop.id, ids),
    tripRequirementSummaries(db, shop.id, ids),
  ]);
  return trips.map((trip) => ({
    id: trip.id,
    title: trip.title,
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    capacity: trip.sellableCapacity,
    booked: trip.booked,
    priceCents: trip.priceCents,
    conditionsHold: trip.conditionsHold,
    sites: (sitesByTrip.get(trip.id)?.sites ?? []).map((site) => site.name),
    requirement: requirementsByTrip.get(trip.id) ?? null,
  }));
}
