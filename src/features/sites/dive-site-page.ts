import { canPersonEditDiveSites } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import {
  getDiveSite,
  getDiveSiteTemplateUpdate,
  listDiveSiteCreatures,
  listUpcomingTripsForSite,
} from "@/db/sites/dive-sites";
import { listTripDives } from "@/db/trips/trips";

/**
 * The dive site page's question in one call: the site, its upcoming
 * departures, its creatures and any template update, and the dives of the
 * soonest `tideDepartures` departures when the site carries a tide station
 * (their tide lines are drawn from them), and whether the reader may edit it. Null when the site is not this
 * shop's live row.
 */
export async function getDiveSitePage(
  db: AppDb,
  shopId: string,
  siteId: string,
  options: { tideDepartures: number; personId: string },
) {
  const site = await getDiveSite(db, shopId, siteId);
  if (!site) return null;
  const [upcomingTrips, creatures, templateUpdate, mayEdit] = await Promise.all([
    listUpcomingTripsForSite(db, shopId, siteId),
    listDiveSiteCreatures(db, shopId, siteId),
    getDiveSiteTemplateUpdate(db, shopId, siteId),
    canPersonEditDiveSites(db, shopId, options.personId),
  ]);
  const tideTrips = site.tideStationId ? upcomingTrips.slice(0, options.tideDepartures) : [];
  const tideDives = await Promise.all(
    tideTrips.map(async (trip) => ({ trip, dives: await listTripDives(db, shopId, trip.tripId) })),
  );
  return { site, upcomingTrips, creatures, templateUpdate, tideDives, mayEdit };
}
