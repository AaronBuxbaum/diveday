import { distanceKm, type GeoPoint } from "@/lib/sites/geo";

/**
 * **Areas** (glossary): the stretches of water The water today has a page for,
 * kept by hand. Each is a name a diver would search for, the zone its boats
 * keep time in, one offshore point the marine forecast is read at, and the
 * NOAA station whose tide table it prints. Adding an area is one entry here.
 *
 * Not the dive-site catalog's areas (`src/content/dive-areas.ts`): those are
 * the catalog's filing and are matched by address. These are places a diver
 * opens in the morning, matched by distance, so one shop can sit in two.
 */

export const WATER_REGIONS = ["florida-keys", "southeast-florida", "florida-panhandle"] as const;
export type WaterRegion = (typeof WATER_REGIONS)[number];

export type WaterArea = {
  slug: string;
  /** The place's own name. A proper noun, so it is not translated. */
  name: string;
  region: WaterRegion;
  timeZone: string;
  /** Offshore, on the reef line or the wrecks, where the marine model has water to read. */
  point: GeoPoint;
  /** A NOAA CO-OPS tide prediction station, ocean side where there is one. */
  tideStationId: string | null;
};

/**
 * How far from an area's point a shop or a catalog site still counts as inside
 * it. The tide-station check's distance (`IMPLAUSIBLE_STATION_DISTANCE_KM`):
 * Key Largo's marinas sit about fifteen kilometers from Molasses, and forty
 * stops short of Islamorada's reef line at the far end of the Upper Keys.
 */
export const AREA_RADIUS_KM = 40;

const EASTERN = "America/New_York";
const CENTRAL = "America/Chicago";

export const WATER_AREAS: readonly WaterArea[] = [
  {
    slug: "key-largo",
    name: "Key Largo",
    region: "florida-keys",
    timeZone: EASTERN,
    point: { latitude: 25.01, longitude: -80.38 },
    // Carysfort Reef: the nearest ocean-side station (`src/db/seed/tides.ts`).
    tideStationId: "8723583",
  },
  {
    slug: "islamorada",
    name: "Islamorada",
    region: "florida-keys",
    timeZone: EASTERN,
    point: { latitude: 24.86, longitude: -80.62 },
    // Alligator Reef, Hawk Channel.
    tideStationId: "8723861",
  },
  {
    slug: "key-west",
    name: "Key West",
    region: "florida-keys",
    timeZone: EASTERN,
    point: { latitude: 24.47, longitude: -81.82 },
    tideStationId: "8724580",
  },
  {
    slug: "fort-lauderdale",
    name: "Fort Lauderdale and Pompano",
    region: "southeast-florida",
    timeZone: EASTERN,
    point: { latitude: 26.17, longitude: -80.08 },
    // Lauderdale-by-the-Sea, Anglin Fishing Pier.
    tideStationId: "8722899",
  },
  {
    slug: "palm-beach",
    name: "Palm Beach and Jupiter",
    region: "southeast-florida",
    timeZone: EASTERN,
    point: { latitude: 26.8, longitude: -80.02 },
    tideStationId: "8722588",
  },
  {
    slug: "stuart",
    name: "Stuart",
    region: "southeast-florida",
    timeZone: EASTERN,
    point: { latitude: 27.16, longitude: -80.13 },
    // South Point, St. Lucie Inlet.
    tideStationId: "8722375",
  },
  {
    slug: "panama-city-beach",
    name: "Panama City Beach",
    region: "florida-panhandle",
    timeZone: CENTRAL,
    point: { latitude: 30.15, longitude: -85.82 },
    tideStationId: "8729210",
  },
  {
    slug: "destin",
    name: "Destin",
    region: "florida-panhandle",
    timeZone: CENTRAL,
    point: { latitude: 30.36, longitude: -86.5 },
    // East Pass.
    tideStationId: "8729511",
  },
];

const BY_SLUG = new Map(WATER_AREAS.map((area) => [area.slug, area]));

export function waterArea(slug: string): WaterArea | null {
  return BY_SLUG.get(slug) ?? null;
}

/** Whether a point (a shop, a catalog site) is close enough to the area to belong to it. */
export function isInsideArea(area: WaterArea, point: GeoPoint): boolean {
  return distanceKm(area.point, point) <= AREA_RADIUS_KM;
}

/**
 * A latitude and longitude box that holds the area's circle, for a database
 * filter to narrow by before `isInsideArea` decides.
 */
export function areaBox(area: WaterArea): {
  minLatitude: number;
  maxLatitude: number;
  minLongitude: number;
  maxLongitude: number;
} {
  const latitudeSpan = AREA_RADIUS_KM / 111;
  const longitudeSpan = AREA_RADIUS_KM / (111 * Math.cos((area.point.latitude * Math.PI) / 180));
  return {
    minLatitude: area.point.latitude - latitudeSpan,
    maxLatitude: area.point.latitude + latitudeSpan,
    minLongitude: area.point.longitude - longitudeSpan,
    maxLongitude: area.point.longitude + longitudeSpan,
  };
}
