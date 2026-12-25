import { expect, it } from "vitest";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import { SOLD_AS_DIVER, trip } from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import { buildTripManifest } from "./manifests";
import { serializeManifests } from "./offline-manifest-serialize";

it("carries confirmed physical identity but never a held person's identifier", () => {
  const manifest = buildTripManifest({
    trip,
    checkpoint: "departure",
    crew: [],
    divers: [
      {
        ...SOLD_AS_DIVER,
        bookingId: "seat",
        personId: "private-person",
        fullName: "Private Name",
        email: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        checkedIn: false,
        rentalFit: { state: "own_kit" },
        nitroxRequested: false,
        readiness: { status: "ready", blockers: [] },
      },
    ],
  });
  const shop = {
    slug: "test",
    name: "Test",
    timezone: "UTC",
    emergencyReference: EMPTY_EMERGENCY_REFERENCE,
  };
  expect(
    serializeManifests({ manifests: [manifest], shop, resolveBlockerText: () => "" }).manifests[0]
      ?.divers[0]?.personId,
  ).toBe("private-person");
  const passenger = manifest.divers[0];
  if (!passenger) throw new Error("passenger fixture missing");
  passenger.identityClaim = { bookedAs: "Held Name" };
  const held = serializeManifests({ manifests: [manifest], shop, resolveBlockerText: () => "" });
  expect(held.manifests[0]?.divers[0]?.personId).toBeUndefined();
  expect(JSON.stringify(held)).not.toContain("private-person");
});

it("saves unresolved count markers for both passengers and crew", () => {
  const manifest = buildTripManifest({
    trip,
    checkpoint: "departure",
    crew: [
      {
        id: "crew",
        fullName: "Crew",
        roles: ["captain"],
        standingRatings: [],
        emergencyContactName: null,
        emergencyContactPhone: null,
        recountRequired: true,
        historicalReviewRequired: true,
      },
    ],
    divers: [
      {
        ...SOLD_AS_DIVER,
        bookingId: "seat",
        fullName: "Guest",
        email: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
        checkedIn: false,
        rentalFit: { state: "own_kit" },
        nitroxRequested: false,
        readiness: { status: "ready", blockers: [] },
        historicalReviewRequired: true,
        recountRequired: true,
      },
    ],
  });
  const saved = serializeManifests({
    manifests: [manifest],
    shop: {
      slug: "test",
      name: "Test",
      timezone: "UTC",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    },
    resolveBlockerText: () => "",
  });
  expect(saved.manifests[0]?.crew[0]?.recountRequired).toBe(true);
  expect(saved.manifests[0]?.crew[0]?.historicalReviewRequired).toBe(true);
  expect(saved.manifests[0]?.divers[0]?.historicalReviewRequired).toBe(true);
  expect(saved.manifests[0]?.divers[0]?.recountRequired).toBe(true);
});
