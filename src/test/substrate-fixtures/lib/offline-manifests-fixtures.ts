// i18n-exempt-file: test fixture; the readiness text is a stand-in for the resolved copy

import {
  OFFLINE_MANIFEST_RECORD_VERSION,
  type OfflineManifestSnapshot,
} from "@/lib/boarding/offline-manifests";
import { EMPTY_EMERGENCY_REFERENCE } from "@/lib/safety/emergency-reference";
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";

/** A copy with two crew on it, each recordable by person id. */
export function crewSnapshot(): OfflineManifestSnapshot {
  const saved = snapshot();
  for (const manifest of saved.manifests) {
    manifest.crew = [
      { id: "crew-dana", fullName: "Dana Divemaster", roles: ["divemaster"] },
      { id: "crew-sal", fullName: "Sal Ortiz", roles: ["captain"] },
    ];
  }
  return saved;
}

/**
 * One manifest per checkpoint, the way a real snapshot is built: the payload
 * comes from `getTripManifests`, which returns the whole `rollCallCheckpoints`
 * list for the trip's planned-dive count. The fixture used to carry only the
 * "departure" manifest, which is what let `canRecordOfflineStatus` read
 * `manifests[0]` for years without a test noticing (DOM-L4).
 */
export function snapshot(): OfflineManifestSnapshot {
  const checkpoints = ["departure", "after_dive_1", "after_dive_2"] as const;
  return {
    version: OFFLINE_MANIFEST_RECORD_VERSION,
    snapshotId: "snapshot-1",
    savedAt: "2026-07-20T11:00:00.000Z",
    expiresAt: "2026-07-27T16:00:00.000Z",
    shop: {
      slug: "blue-mantis",
      name: "Blue Mantis",
      timezone: "America/New_York",
      emergencyReference: EMPTY_EMERGENCY_REFERENCE,
    },
    manifests: checkpoints.map((checkpoint) => ({
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: "trip-1",
        title: "Two-Tank Reef",
        startsAt: "2026-07-20T12:00:00.000Z",
        endsAt: "2026-07-20T16:00:00.000Z",
        plannedDives: 2,
      },
      checkpoint,
      crew: [],
      summary: {
        totalDivers: 2,
        ready: 1,
        blocked: 1,
        boarded: 0,
        notBoarded: 0,
        notBackAboard: 0,
        awaiting: 2,
        unaccountedFor: 2,
        overCapacity: 0,
        overBoatCapacity: 0,
        notHere: 0,
      },
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "ready",
          fullName: "Ready Diver",
          email: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "not_recorded" as const },
          nitroxRequested: false,
        },
        {
          ...SOLD_AS_DIVER,
          bookingId: "blocked",
          fullName: "Blocked Diver",
          email: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          readiness: {
            status: "blocked",
            blockers: [{ code: "waiver_pending", text: "Waiver pending." }],
          },
          rentalFit: { state: "not_recorded" as const },
          nitroxRequested: false,
        },
      ],
    })),
  };
}
