import { describe, expect, it } from "vitest";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import { record } from "@/test/narrow";
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import type { TripManifest } from "./manifest-types";
import { serializeManifests } from "./offline-manifests";

/**
 * **The medical alert for the crew on the dock copy** (glossary *Medical alert for the crew*): the
 * fact rides on every copy, the words
 * only on a copy saved by a reader allowed them on this departure.
 */
const shop = {
  slug: "blue-mantis",
  name: "Blue Mantis",
  timezone: "America/New_York",
  emergencyReference: EMPTY_EMERGENCY_REFERENCE,
};

function manifestWith(diver: Partial<TripManifest["divers"][number]>): TripManifest {
  return {
    trip: {
      ...MANIFEST_TRIP_FACTS,
      id: "trip-1",
      title: "Afternoon reef charter",
      startsAt: new Date("2026-07-20T12:00:00.000Z"),
      endsAt: new Date("2026-07-20T16:00:00.000Z"),
      plannedDives: 1,
    },
    checkpoint: "departure",
    crew: [],
    completeness: {
      complete: false,
      diversAccountedFor: false,
      crewAccountedFor: false,
      reason: "divers_awaiting",
      crewReason: "crew_none_assigned",
      crewCounts: { crewAwaiting: 0, crewNotBackAboard: 0, crewAshore: 0, crewAssigned: 0 },
    },
    divers: [
      {
        ...SOLD_AS_DIVER,
        bookingId: "booking-1",
        fullName: "Maya Ortiz",
        email: "maya@example.com",
        emergencyContactName: null,
        emergencyContactPhone: null,
        readiness: { status: "ready", blockers: [] },
        rentalFit: { state: "own_kit" },
        nitroxRequested: false,
        checkedIn: false,
        rollCall: undefined,
        buddyAlert: null,
        ...diver,
      },
    ],
    summary: {
      totalDivers: 1,
      ready: 1,
      blocked: 0,
      boarded: 0,
      notBoarded: 0,
      notBackAboard: 0,
      awaiting: 1,
      unaccountedFor: 1,
      overCapacity: 0,
      overBoatCapacity: 0,
      notHere: 0,
    },
  };
}

const save = (diver: Partial<TripManifest["divers"][number]>) =>
  record(
    serializeManifests({
      manifests: [manifestWith(diver)],
      shop,
      resolveBlockerText: (blocker) => blocker.code,
      checklist: [],
      boatSafety: null,
    }).manifests[0]?.divers[0],
  );

describe("the dock copy of a medical alert", () => {
  it("carries the fact and never any words: the server serializes none into a payload", () => {
    const row = save({ medicalAlert: true, medicalAlertRelease: "r1" });
    expect(row.medicalAlert).toEqual({ release: "r1" });
    expect(JSON.stringify(row)).not.toContain("EpiPen");
  });

  it("writes no field for a diver with no alert", () => {
    expect("medicalAlert" in save({})).toBe(false);
    expect("medicalAlert" in save({ medicalAlert: false })).toBe(false);
  });

  it("never carries it on a held seat", () => {
    const row = save({
      medicalAlert: true,
      identityClaim: { bookedAs: "Someone Else" },
      readiness: { status: "blocked", blockers: [{ code: "identity_unconfirmed" }] },
    });
    expect(row.identityWithheld).toBe(true);
    expect("medicalAlert" in row).toBe(false);
  });
});

it("carries a diver's dietary note onto the dock copy", () => {
  const payload = serializeManifests({
    manifests: [manifestWith({ dietaryNote: "No shellfish" })],
    shop,
    resolveBlockerText: (blocker) => blocker.code,
  });
  expect(payload.manifests[0]?.divers[0]?.dietaryNote).toBe("No shellfish");
});
