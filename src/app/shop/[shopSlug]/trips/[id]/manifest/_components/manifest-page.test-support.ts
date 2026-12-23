import type { TripManifest } from "@/lib/boarding/manifest-types";
import { aManifestCrewMember, aTripManifest } from "@/test/manifest";
import { MANIFEST_TRIP_FACTS } from "@/test/substrate-fixtures/lib/manifest-test-fixtures";

/**
 * **One checkpoint's manifest, assembled by hand** — the fixture the page's pure helpers
 * (`open-checkpoint`, `head-count-view`, `buddy-builder-view`, `offline-payload`) are called
 * against.
 */
export function crewMember(
  overrides: Partial<TripManifest["crew"][number]> = {},
): TripManifest["crew"][number] {
  return aManifestCrewMember({
    id: "00000000-0000-4000-8000-0000000000c1",
    fullName: "Keiko Tanaka",
    emergencyContactName: "Haru Tanaka",
    emergencyContactPhone: "+81-3-555-0103",
    buddyTeams: [],
    ...overrides,
  });
}

export function tripManifest(overrides: Partial<TripManifest> = {}): TripManifest {
  return aTripManifest({
    trip: {
      ...MANIFEST_TRIP_FACTS,
      id: "00000000-0000-4000-8000-0000000000ff",
      title: "Molasses Reef two-tank",
      startsAt: new Date("2026-09-11T12:00:00.000Z"),
      endsAt: new Date("2026-09-11T16:00:00.000Z"),
      plannedDives: 2,
    },
    ...overrides,
  });
}
