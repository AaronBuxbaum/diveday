import { describe, expect, it } from "vitest";
import {
  crewMember,
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import type { ManifestBuddyTeam, ManifestDiverInput } from "./manifest-types";
import { buildTripManifest, type RollCallRecord, splitBuddyTeamIds } from "./manifests";

const trip = {
  ...MANIFEST_TRIP_FACTS,
  id: "trip-1",
  title: "Two-Tank Reef",
  startsAt: new Date("2026-07-20T12:00:00.000Z"),
  endsAt: new Date("2026-07-20T16:00:00.000Z"),
  plannedDives: 2,
};

const at = (state: RollCallRecord["state"]): RollCallRecord => ({
  state,
  occurredAt: new Date("2026-07-20T11:45:00.000Z"),
  recordedByName: "Dana Reyes",
});
const boardedAt = () => at("boarded");
const notBoardedAt = () => at("not_boarded");

const diver = (
  bookingId: string,
  fullName: string,
  extra: Partial<ManifestDiverInput> = {},
): ManifestDiverInput => ({
  ...SOLD_AS_DIVER,
  bookingId,
  fullName,
  email: null,
  emergencyContactName: null,
  emergencyContactPhone: null,
  readiness: { status: "ready", blockers: [] },
  rentalFit: { state: "own_kit" as const },
  nitroxRequested: false,
  checkedIn: false,
  ...extra,
});
const team = (teamId: string, others: ManifestBuddyTeam["others"]) => ({ teamId, others });
const otherDiver = (bookingId: string, fullName: string) =>
  ({ kind: "diver", bookingId, fullName }) as const;

describe("buddy teams — who is missing, by name (ADR 20260804-buddy-teams)", () => {
  it("names the teammates who raise the alert, and nobody on a row without one", () => {
    const manifest = buildTripManifest({
      trip,
      checkpoint: "after_dive_1",
      crew: [],
      divers: [
        diver("booking-tom", "Tom Okafor", {
          rollCall: boardedAt(),
          buddyTeam: team("team-1", [
            otherDiver("booking-lena", "Lena Fischer"),
            otherDiver("booking-ravi", "Ravi Patel"),
            // A stale reference is dropped, never named.
            otherDiver("booking-gone", "Ghost Person"),
          ]),
        }),
        // Back aboard: not the one the alert is about.
        diver("booking-lena", "Lena Fischer", { rollCall: boardedAt() }),
        diver("booking-ravi", "Ravi Patel", { rollCall: notBoardedAt() }),
      ],
    });
    const byId = (id: string) => manifest.divers.find((d) => d.bookingId === id);
    expect(byId("booking-tom")?.buddyAlert).toBe("separated_after_dive");
    expect(byId("booking-tom")?.buddyMissing).toEqual(["Ravi Patel"]);
    expect(byId("booking-lena")?.buddyMissing).toEqual([]);
    expect(byId("booking-ravi")?.buddyMissing).toEqual([]);
  });

  it("names the teammate staying ashore at departure, but no one on a row not aboard", () => {
    const manifest = buildTripManifest({
      trip,
      checkpoint: "departure",
      crew: [],
      divers: [
        diver("booking-tom", "Tom Okafor", {
          rollCall: boardedAt(),
          buddyTeam: team("team-1", [otherDiver("booking-lena", "Lena Fischer")]),
        }),
        diver("booking-lena", "Lena Fischer", {
          rollCall: notBoardedAt(),
          buddyTeam: team("team-1", [otherDiver("booking-tom", "Tom Okafor")]),
        }),
      ],
    });
    const byId = (id: string) => manifest.divers.find((d) => d.bookingId === id);
    expect(byId("booking-tom")?.buddyAlert).toBe("teammate_ashore");
    expect(byId("booking-tom")?.buddyMissing).toEqual(["Lena Fischer"]);
    expect(byId("booking-lena")?.buddyAlert).toBeNull();
    expect(byId("booking-lena")?.buddyMissing).toEqual([]);
  });

  it("names a guide who is not back aboard, and never a guide the roster does not hold", () => {
    const manifest = buildTripManifest({
      trip,
      checkpoint: "after_dive_1",
      crew: [
        crewMember({
          id: "dm",
          fullName: "Dana Reyes",
          roles: ["divemaster"],
          rollCall: notBoardedAt(),
        }),
      ],
      divers: [
        diver("booking-tom", "Tom Okafor", {
          rollCall: boardedAt(),
          buddyTeam: team("team-1", [
            { kind: "crew", personId: "dm", fullName: "Dana Reyes" },
            { kind: "crew", personId: "gone", fullName: "Ghost Guide" },
          ]),
        }),
      ],
    });
    expect(manifest.divers[0]).toMatchObject({
      buddyAlert: "separated_after_dive",
      buddyMissing: ["Dana Reyes"],
    });
    expect(splitBuddyTeamIds(manifest, "separated_after_dive")).toEqual(new Set(["team-1"]));
  });

  it("names only the teammate nobody has answered for at the dock", () => {
    const manifest = buildTripManifest({
      trip,
      checkpoint: "departure",
      crew: [],
      divers: [
        diver("booking-tom", "Tom Okafor", {
          rollCall: boardedAt(),
          buddyTeam: team("team-1", [
            otherDiver("booking-lena", "Lena Fischer"),
            otherDiver("booking-ravi", "Ravi Patel"),
            otherDiver("booking-gone", "Ghost Person"),
          ]),
        }),
        diver("booking-lena", "Lena Fischer"),
        diver("booking-ravi", "Ravi Patel", { rollCall: boardedAt() }),
      ],
    });
    expect(manifest.divers[0]?.buddyAlert).not.toBeNull();
    expect(manifest.divers[0]?.buddyMissing).toEqual(["Lena Fischer"]);
  });

  it("names nobody after a dive while a teammate is still to be counted", () => {
    const manifest = buildTripManifest({
      trip,
      checkpoint: "after_dive_1",
      crew: [],
      divers: [
        diver("booking-tom", "Tom Okafor", {
          rollCall: boardedAt(),
          buddyTeam: team("team-1", [otherDiver("booking-lena", "Lena Fischer")]),
        }),
        diver("booking-lena", "Lena Fischer"),
      ],
    });
    expect(manifest.divers[0]).toMatchObject({ buddyAlert: null, buddyMissing: [] });
  });

  it("raises nothing at the dock over a teammate no longer on the manifest", () => {
    const manifest = buildTripManifest({
      trip,
      checkpoint: "departure",
      crew: [],
      divers: [
        diver("booking-tom", "Tom Okafor", {
          rollCall: boardedAt(),
          buddyTeam: team("team-1", [
            otherDiver("booking-gone", "Ghost Person"),
            { kind: "crew", personId: "gone", fullName: "Ghost Guide" },
          ]),
        }),
      ],
    });
    expect(manifest.divers[0]).toMatchObject({ buddyAlert: null, buddyMissing: [] });
  });
});
