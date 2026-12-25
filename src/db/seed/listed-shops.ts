import { upsertTripRequirements } from "@/db/boarding/readiness";
import type { DbExecutor } from "@/db/client";
import { diveSites, executedDives, shops, tripsWithDeleted } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { demoEmail } from "@/lib/messages/simulator-email";
import { HOUR_MS } from "@/lib/time/clock";
import { at, DEMO_SHOP_TIMEZONE } from "./clock";
import { LISTED_SHOP_SLUGS } from "./identifiers";

/**
 * **Two listed shops beside the demo.**
 *
 * The canonical demo is a demo, and a demo stays out of the sitemap, the
 * agent feeds and every other listing a search engine reads. These two are
 * real (`isDemo: false`) rows with one dive site each and a handful of public
 * departures inside the next two weeks, so the sitemap and a listed shop's
 * own dive-site page have a shop to show.
 *
 * They are deliberately thin: no staff, no logins, no bookings, no history.
 * Nothing signs into them, nothing resets them (`/api/test/reset` restores
 * the demo's schedule and purges minted demos, and touches neither), and
 * nothing about them is personal. A test that needs a *shop* uses
 * `privateShop`; these exist so a *listed* shop exists at all.
 *
 * Not a seed scenario the demo shop owns — `seedDemoSchedule` seeds one
 * shop's board and re-runs on reset; this runs once, beside the shop's own
 * stable half, in `seedDemo`.
 */
export { LISTED_SHOP_SLUGS } from "./identifiers";

export async function seedListedShops(db: DbExecutor): Promise<void> {
  const shopIds = await insertListedShops(db);
  const siteIds = await insertListedSites(db, shopIds);
  await scheduleListedDepartures(db, shopIds, siteIds);
  await logYesterdaysReefDive(db, shopIds.reefLine, siteIds.frenchReef);
}

type ListedShopIds = { reefLine: string; keysCurrent: string };
type ListedSiteIds = { frenchReef: string; spiegelGrove: string };

async function insertListedShops(db: DbExecutor): Promise<ListedShopIds> {
  const address = {
    addressLocality: "Key Largo",
    addressRegion: "FL",
    addressPostalCode: "33037",
    addressCountry: "US",
  };
  const [reefLine, keysCurrent] = await db
    .insert(shops)
    .values([
      {
        name: "Reef Line Divers",
        slug: LISTED_SHOP_SLUGS[0],
        tagline: "Two tanks on the outer reef, every morning.",
        timezone: DEMO_SHOP_TIMEZONE,
        unitsConfirmedAt: at(-30, 9),
        contactEmail: demoEmail("reefline.desk"),
        // Its Morning Report is public, so the area page has a crew record to show.
        morningReportEnabled: true,
        addressStreet: "88 Marina Way",
        latitude: 25.09,
        longitude: -80.44,
        ...address,
      },
      {
        name: "Keys Current Charters",
        slug: LISTED_SHOP_SLUGS[1],
        tagline: "Wrecks and drift dives, small groups.",
        timezone: DEMO_SHOP_TIMEZONE,
        unitsConfirmedAt: at(-30, 9),
        contactEmail: demoEmail("keyscurrent.desk"),
        addressStreet: "12 Dock Road",
        latitude: 25.08,
        longitude: -80.45,
        ...address,
      },
    ])
    .returning({ id: shops.id });
  if (!reefLine || !keysCurrent) throw new Error("seedListedShops: shops did not insert");

  return { reefLine: reefLine.id, keysCurrent: keysCurrent.id };
}

async function insertListedSites(db: DbExecutor, shopIds: ListedShopIds): Promise<ListedSiteIds> {
  const [frenchReef, spiegelGrove] = await db
    .insert(diveSites)
    .values([
      {
        shopId: shopIds.reefLine,
        name: "French Reef",
        slug: "french-reef",
        locationName: "Key Largo National Marine Sanctuary",
        forecastLatitude: 25.0347,
        forecastLongitude: -80.3495,
      },
      {
        shopId: shopIds.keysCurrent,
        name: "Spiegel Grove",
        slug: "spiegel-grove",
        locationName: "Key Largo National Marine Sanctuary",
        forecastLatitude: 25.0672,
        forecastLongitude: -80.3055,
        minimumCertificationLevel: "advanced_open_water",
      },
    ])
    .returning({ id: diveSites.id });
  if (!frenchReef || !spiegelGrove) throw new Error("seedListedShops: sites did not insert");

  return { frenchReef: frenchReef.id, spiegelGrove: spiegelGrove.id };
}

function listedDepartures(shopIds: ListedShopIds, siteIds: ListedSiteIds) {
  return [
    // Reef Line: a morning two-tank most days, one afternoon.
    {
      shopId: shopIds.reefLine,
      diveSiteId: siteIds.frenchReef,
      title: "Morning Two-Tank Reef",
      startsAt: at(1, 8),
      capacity: 12,
      priceCents: 11_000,
    },
    {
      shopId: shopIds.reefLine,
      diveSiteId: siteIds.frenchReef,
      title: "Afternoon Reef",
      startsAt: at(2, 13),
      capacity: 12,
      priceCents: 9_500,
    },
    {
      shopId: shopIds.reefLine,
      diveSiteId: siteIds.frenchReef,
      title: "Morning Two-Tank Reef",
      startsAt: at(5, 8, 30),
      capacity: 12,
      priceCents: 11_000,
    },
    {
      shopId: shopIds.reefLine,
      diveSiteId: siteIds.frenchReef,
      title: "Morning Two-Tank Reef",
      startsAt: at(10, 8),
      capacity: 12,
      priceCents: 11_000,
    },
    // Keys Current: wrecks, which ask for an Advanced card.
    {
      shopId: shopIds.keysCurrent,
      diveSiteId: siteIds.spiegelGrove,
      title: "Spiegel Grove Wreck",
      startsAt: at(1, 9),
      capacity: 8,
      priceCents: 14_500,
    },
    {
      shopId: shopIds.keysCurrent,
      diveSiteId: siteIds.spiegelGrove,
      title: "Spiegel Grove Wreck",
      startsAt: at(3, 8),
      capacity: 8,
      priceCents: 14_500,
    },
    {
      shopId: shopIds.keysCurrent,
      diveSiteId: siteIds.spiegelGrove,
      title: "Wreck and Drift",
      startsAt: at(6, 13, 30),
      capacity: 8,
      priceCents: 15_500,
    },
    {
      shopId: shopIds.keysCurrent,
      diveSiteId: siteIds.spiegelGrove,
      title: "Spiegel Grove Wreck",
      startsAt: at(12, 8),
      capacity: 8,
      priceCents: 14_500,
    },
  ];
}

const DEPARTURE_MS = 4 * HOUR_MS;

async function scheduleListedDepartures(
  db: DbExecutor,
  shopIds: ListedShopIds,
  siteIds: ListedSiteIds,
): Promise<void> {
  for (const { diveSiteId, ...departure } of listedDepartures(shopIds, siteIds)) {
    const trip = await createTrip(db, {
      ...departure,
      dives: [{ diveSiteId }],
      endsAt: new Date(departure.startsAt.getTime() + DEPARTURE_MS),
    });
    if (!trip) throw new Error(`seedListedShops: ${departure.title} did not insert`);
    if (departure.shopId === shopIds.keysCurrent) {
      await upsertTripRequirements(db, {
        shopId: shopIds.keysCurrent,
        tripId: trip.id,
        requiresWaiver: true,
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: ["wreck"],
        requiresNitrox: false,
        requiresPayment: false,
      });
    }
  }
}

// Yesterday's morning on French Reef, as the crew logged it after the dive:
// the record Reef Line's Morning Report and The water today both show.
async function logYesterdaysReefDive(
  db: DbExecutor,
  shopId: string,
  frenchReefId: string,
): Promise<void> {
  const [yesterday] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId,
      title: "Morning Two-Tank Reef",
      startsAt: at(-1, 8),
      endsAt: at(-1, 12),
      capacity: 12,
      plannedDives: 1,
      priceCents: 11_000,
    })
    .returning({ id: tripsWithDeleted.id });
  if (!yesterday) throw new Error("seedListedShops: yesterday's departure did not insert");
  await db.insert(executedDives).values({
    shopId,
    tripId: yesterday.id,
    diveNumber: 1,
    actualSiteId: frenchReefId,
    enteredAt: at(-1, 9),
    exitedAt: at(-1, 9, 50),
    observedConditions: { visibility: "60–70 ft", current: "Light, running north" },
  });
}
