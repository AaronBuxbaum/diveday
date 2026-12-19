import type { ExecutedDive } from "@/db/schema/trips";

const MADE_AT = new Date("2026-06-01T12:00:00Z");

export function anExecutedDive(overrides: Partial<ExecutedDive> = {}): ExecutedDive {
  return {
    id: "executed-1",
    shopId: "shop-1",
    tripId: "trip-1",
    diveNumber: 1,
    actualSiteId: null,
    enteredAt: null,
    exitedAt: null,
    maxDepthMeters: null,
    observedConditions: null,
    notRecorded: [],
    observedSpeciesSlug: null,
    observedSpeciesEntries: [],
    planChangeReason: null,
    planChangeNote: null,
    recordedByPersonId: null,
    deletedAt: null,
    deletedByPersonId: null,
    createdAt: MADE_AT,
    updatedAt: MADE_AT,
    ...overrides,
  };
}
