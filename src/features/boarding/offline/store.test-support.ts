import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { TEST_FROZEN_CLOCK } from "@/test/frozen-clock";
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import { OFFLINE_MANIFEST_PENDING_GRACE_MS } from "./storage";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const FROZEN_MS = Date.parse(TEST_FROZEN_CLOCK);

/** The same record a day past the ceiling: the reprieve is over, pending or not. */
export const EXPIRED_PAST_GRACE = new Date(
  FROZEN_MS - OFFLINE_MANIFEST_PENDING_GRACE_MS - DAY_MS,
).toISOString();

export const payload: OfflineManifestPayload = {
  shop: {
    slug: "blue-mantis",
    name: "Blue Mantis Divers",
    timezone: "America/New_York",
    emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
  },
  manifests: [
    {
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: "11111111-1111-1111-1111-111111111111",
        title: "Two-Tank Reef — Molasses & French",
        startsAt: "2026-08-01T13:00:00.000Z",
        endsAt: "2026-08-01T16:30:00.000Z",
        plannedDives: 2,
      },
      checkpoint: "departure",
      crew: [
        {
          // A copy saved since H-20260814-where-diveday-sit-between carries the crew member's person id, which
          // is what makes the crew half of the head count recordable here.
          id: "33333333-3333-3333-3333-333333333333",
          fullName: "Sal Moretti",
          roles: ["captain"],
        },
      ],
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "22222222-2222-2222-2222-222222222222",
          fullName: "Nora Quinn",
          email: null,
          emergencyContactName: "Sam Quinn",
          emergencyContactPhone: "+1-305-555-0100",
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "not_recorded" as const },
          nitroxRequested: false,
          rollCall: undefined,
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
    },
  ],
};

// A trip saved by a *different* shop on the same device/browser — the
// cross-tenant scenario purgeOfflineManifestsExceptShop exists to close (see
// ADR 20260726-shopwide-offline-manifest-priming).
export const otherShopPayload: OfflineManifestPayload = {
  shop: {
    slug: "reef-runners",
    name: "Reef Runners",
    timezone: "America/New_York",
    emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
  },
  manifests: [
    {
      ...payload.manifests[0],
      trip: {
        ...payload.manifests[0].trip,
        id: "44444444-4444-4444-4444-444444444444",
        title: "Morning Two-Tank",
        startsAt: "2026-08-02T13:00:00.000Z",
        endsAt: "2026-08-02T16:30:00.000Z",
      },
    },
  ],
};

/** Backdates a stored record's plaintext expiry without touching its ciphertext. */
export function patchStoredExpiresAt(tripId: string, expiresAt: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("diveday-offline-manifests");
    request.onsuccess = () => {
      const db = request.result;
      const getRequest = db
        .transaction("manifests", "readonly")
        .objectStore("manifests")
        .get(tripId);
      getRequest.onsuccess = () => {
        const record = getRequest.result;
        record.expiresAt = expiresAt;
        const writeTransaction = db.transaction("manifests", "readwrite");
        writeTransaction.objectStore("manifests").put(record);
        writeTransaction.oncomplete = () => {
          db.close();
          resolve();
        };
        writeTransaction.onerror = () => reject(writeTransaction.error);
      };
      getRequest.onerror = () => reject(getRequest.error);
    };
    request.onerror = () => reject(request.error);
  });
}
