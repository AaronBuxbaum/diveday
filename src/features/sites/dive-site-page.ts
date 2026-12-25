import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { listUpcomingTripsForSite } from "@/db/sites/dive-site-departures";
import { getDiveSiteTemplateUpdate } from "@/db/sites/dive-site-template-updates";
import { getDiveSite, listDiveSiteCreatures } from "@/db/sites/dive-sites";
import { listTripDivesFor } from "@/db/trips/trips";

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
    canPerson(db, shopId, options.personId, "editDiveSites"),
  ]);
  const tideTrips = site.tideStationId ? upcomingTrips.slice(0, options.tideDepartures) : [];
  const divesByTrip = tideTrips.length
    ? await listTripDivesFor(
        db,
        shopId,
        tideTrips.map((trip) => trip.tripId),
      )
    : null;
  const tideDives = tideTrips.map((trip) => ({ trip, dives: divesByTrip?.get(trip.tripId) ?? [] }));
  return { site, upcomingTrips, creatures, templateUpdate, tideDives, mayEdit };
}
