import type { DiveBriefing } from "@/app/s/[shopSlug]/trips/[id]/_components/types";
import type { TripDive } from "@/db/schema/trips";

type DiveSite = NonNullable<DiveBriefing["diveSite"]>;

const MADE_AT = new Date("2026-06-01T12:00:00Z");

export function aDiveSite(overrides: Partial<DiveSite> = {}): DiveSite {
  return {
    id: "site-1",
    shopId: "shop-1",
    sourceTemplateId: null,
    sourceTemplateVersion: null,
    templateUpdateUndo: null,
    name: "French Reef",
    slug: "french-reef",
    description: null,
    locationName: null,
    forecastLatitude: null,
    forecastLongitude: null,
    tideStationId: null,
    tideStationConfirmed: false,
    tidePreference: "any",
    satelliteImageUrl: null,
    routeImageUrl: null,
    imageUrls: [],
    marineLife: null,
    marineLifeDescription: null,
    conservationNote: null,
    difficultyLevel: null,
    snorkelSuitable: null,
    depthRange: null,
    depthMinMeters: null,
    maxDepthMeters: null,
    expectedBottomTimeMinutes: null,
    currentNote: null,
    divePlan: null,
    fitTone: null,
    fitNote: null,
    fieldGuideTipsHeading: null,
    landmarks: [],
    routePoints: [],
    routeLabel: null,
    routeNote: null,
    routeZoom: 16,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    deletedAt: null,
    rowVersion: 0,
    planningNote: null,
    planningNoteAt: null,
    planningNoteByPersonId: null,
    closedFrom: null,
    closedUntil: null,
    closureReason: null,
    createdAt: MADE_AT,
    ...overrides,
  };
}

export function aTripDive(overrides: Partial<TripDive> = {}): TripDive {
  return {
    id: "dive-1",
    tripId: "trip-1",
    diveNumber: 1,
    title: null,
    diveSiteId: null,
    description: null,
    travelMinutes: null,
    createdAt: MADE_AT,
    ...overrides,
  };
}

export type DiveBriefingOverrides = {
  dive?: Partial<TripDive>;
  diveSite?: Partial<DiveSite> | null;
  creatures?: DiveBriefing["creatures"];
};

export function aDiveBriefing(overrides: DiveBriefingOverrides = {}): DiveBriefing {
  return {
    dive: aTripDive(overrides.dive),
    diveSite: overrides.diveSite === null ? null : aDiveSite(overrides.diveSite),
    creatures: overrides.creatures ?? [],
  };
}

export function aCreature(
  overrides: Partial<DiveBriefing["creatures"][number]> = {},
): DiveBriefing["creatures"][number] {
  return {
    id: "creature-1",
    slug: "green-sea-turtle",
    name: "Green sea turtle",
    plural: "Green sea turtles",
    scientificName: "Chelonia mydas",
    kind: "Reptile",
    description: "A grazing turtle.",
    preparationTip: "Stay level and let it pass.",
    imageUrl: "/marine-life/green-sea-turtle.jpg",
    ...overrides,
  };
}
