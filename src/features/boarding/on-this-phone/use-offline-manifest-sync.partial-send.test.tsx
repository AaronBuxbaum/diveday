import { claimOfflineManifestSnapshot } from "@/lib/boarding/offline-manifest-identity";
// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadOfflineManifest,
  saveOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { router } from "@/test/client-navigation";
import { anOfflineManifestEnvelope, anOfflineRollCallEvent } from "@/test/offline-manifest";
import { useOfflineManifestSync } from "./use-offline-manifest-sync";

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
const t = staffTranslator("en-US");

const holding = (...marks: ("pending" | "applied")[]): OfflineManifestEnvelope => ({
  ...base,
  events: marks.map((syncStatus, index) =>
    anOfflineRollCallEvent({
      clientEventId: `mark-${index}`,
      tripId: base.snapshot.manifests[0].trip.id,
      syncStatus,
    }),
  ),
});

beforeEach(() => {
  router.refresh.mockClear();
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  vi.mocked(claimOfflineManifestSnapshot).mockResolvedValue(base.snapshot);
});
afterEach(cleanup);

it("re-reads the page when one of two marks lands and the phone woke while they were sent", async () => {
  const sending = Promise.withResolvers<OfflineManifestEnvelope>();
  vi.mocked(loadOfflineManifest).mockResolvedValue(holding("pending", "pending"));
  vi.mocked(saveOfflineManifest).mockResolvedValue(holding("pending", "pending"));
  vi.mocked(syncOfflineManifest).mockReturnValue(sending.promise);
  const { result } = renderHook(() => useOfflineManifestSync(base.snapshot, t));
  await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
  await act(() => window.dispatchEvent(new Event("focus")));
  await act(async () => {});
  expect(router.refresh).not.toHaveBeenCalled();
  vi.mocked(loadOfflineManifest).mockResolvedValue(holding("applied", "pending"));
  await act(async () => sending.resolve(holding("applied", "pending")));
  await waitFor(() => expect(result.current.saved?.events[0]?.syncStatus).toBe("applied"));
  expect(router.refresh).toHaveBeenCalled();
});

it("leaves the page alone when the phone wakes to the same marks still waiting", async () => {
  vi.mocked(loadOfflineManifest).mockResolvedValue(holding("pending", "pending"));
  vi.mocked(saveOfflineManifest).mockResolvedValue(holding("pending", "pending"));
  vi.mocked(syncOfflineManifest).mockReturnValue(new Promise(() => {}));
  const { result } = renderHook(() => useOfflineManifestSync(base.snapshot, t));
  await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
  const shown = result.current.saved;
  vi.mocked(loadOfflineManifest).mockResolvedValue(holding("pending", "pending"));
  await act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(result.current.saved).not.toBe(shown));
  expect(router.refresh).not.toHaveBeenCalled();
});
