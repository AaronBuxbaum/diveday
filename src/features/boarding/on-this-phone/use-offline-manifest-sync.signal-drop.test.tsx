import { claimOfflineManifestSnapshot } from "@/lib/boarding/offline-manifest-identity";
// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadOfflineManifest,
  saveOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import { requestBackgroundFlush } from "@/lib/boarding/background-flush";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import "@/test/client-navigation";
import { anOfflineManifestEnvelope, anOfflineRollCallEvent } from "@/test/offline-manifest";
import { useOfflineManifestSync } from "./use-offline-manifest-sync";

vi.mock("@/lib/boarding/background-flush", () => ({ requestBackgroundFlush: vi.fn() }));
vi.mock("@/features/boarding/offline", () => ({
  subscribeOfflineManifestChanges: () => () => {},
  beginOfflineTenantVerificationRound: async () => 1,
  loadOfflineManifest: vi.fn(),
  primeOfflineManifestShell: async () => undefined,
  saveOfflineManifest: vi.fn(),
  syncOfflineManifest: vi.fn(),
}));
vi.mock("@/lib/boarding/offline-manifest-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/boarding/offline-manifest-identity")>()),
  claimOfflineManifestSnapshot: vi.fn(),
  fetchOfflineManifestIdentity: async () => ({ shopSlug: base.snapshot.shop.slug }),
  fetchOfflineManifestShopSlug: async () => base.snapshot.shop.slug,
}));

const base = anOfflineManifestEnvelope();
const online = (on: boolean) =>
  Object.defineProperty(navigator, "onLine", { configurable: true, value: on });
const waiting: OfflineManifestEnvelope = {
  ...base,
  events: [
    anOfflineRollCallEvent({
      clientEventId: "mark-0",
      tripId: base.snapshot.manifests[0].trip.id,
      syncStatus: "pending",
    }),
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  online(true);
  vi.mocked(claimOfflineManifestSnapshot).mockResolvedValue(base.snapshot);
  vi.mocked(loadOfflineManifest).mockResolvedValue(waiting);
});
afterEach(cleanup);

it("hands a waiting mark to background sync when signal drops while the copy is saved", async () => {
  vi.mocked(saveOfflineManifest).mockImplementation(async () => {
    online(false);
    return waiting;
  });
  const { result } = renderHook(() =>
    useOfflineManifestSync(base.snapshot, staffTranslator("en-US")),
  );
  await waitFor(() => expect(result.current.settled).toBe(true));
  await waitFor(() => expect(requestBackgroundFlush).toHaveBeenCalled());
  expect(syncOfflineManifest).not.toHaveBeenCalled();
});
