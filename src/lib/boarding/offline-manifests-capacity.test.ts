import { expect, it } from "vitest";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import { aTripManifest } from "@/test/manifest";
import { MANIFEST_TRIP_FACTS } from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import { buildTripManifest } from "./manifests";
import { serializeManifests } from "./offline-manifest-serialize";

it("keeps the boat's total-person certificate limit through the saved JSON", () => {
  const manifest = buildTripManifest({
    trip: {
      ...MANIFEST_TRIP_FACTS,
      id: "trip-1",
      title: "Two-Tank Reef",
      startsAt: new Date("2026-07-20T12:00:00.000Z"),
      endsAt: new Date("2026-07-20T16:00:00.000Z"),
      plannedDives: 2,
      certifiedTotalPersons: 12,
    },
    checkpoint: "departure",
    crew: [],
    divers: [],
  });
  const payload = serializeManifests({
    manifests: [manifest],
    shop: {
      slug: "blue-mantis",
      name: "Blue Mantis",
      timezone: "America/New_York",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    },
    resolveBlockerText: (blocker) => blocker.code,
  });
  expect(JSON.parse(JSON.stringify(payload)).manifests[0].trip.certifiedTotalPersons).toBe(12);
  expect(payload.manifests[0]?.trip.certifiedTotalPersons).toBe(12);
});

it("saves meeting day zero when nobody aboard carries a roll to read one from", () => {
  const payload = serializeManifests({
    manifests: [aTripManifest({ crew: [], divers: [] })],
    shop: {
      slug: "blue-mantis",
      name: "Blue Mantis",
      timezone: "America/New_York",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    },
    resolveBlockerText: (blocker) => blocker.code,
  });
  expect(payload.rollCallMeetingDay).toBe(0);
});
