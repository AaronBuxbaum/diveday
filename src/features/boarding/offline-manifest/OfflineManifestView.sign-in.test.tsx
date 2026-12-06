// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listOfflineManifests, syncOfflineManifest } from "@/features/boarding/offline";
import { nowDate } from "@/lib/time/clock";
import { OfflineManifestView } from "./OfflineManifestView";
import { envelope, setOnline } from "./view-fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/offline-manifest",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/boarding/offline", async () => ({
  OfflineManifestError: (
    await vi.importActual<typeof import("@/features/boarding/offline")>(
      "@/features/boarding/offline",
    )
  ).OfflineManifestError,
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  listOfflineManifests: vi.fn(),
  loadOfflineManifest: vi.fn(),
  purgeOfflineManifestsExceptShop: vi.fn().mockResolvedValue([]),
  syncOfflineManifest: vi.fn(),
  readDiscardedOfflineRecords: vi.fn().mockResolvedValue([]),
  acknowledgeDiscardedOfflineRecords: vi.fn().mockResolvedValue(undefined),
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
}));

beforeEach(() => {
  setOnline(true);
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("asks a signed-out phone to sign in to send its marks, not to find signal (mobile-dock-04)", async () => {
  const pending = envelope("trip-1", "Two-Tank Reef", {
    events: [
      {
        clientEventId: "evt-1",
        snapshotId: "snap-trip-1",
        snapshotSavedAt: nowDate().toISOString(),
        tripId: "trip-1",
        bookingId: "booking-1",
        checkpoint: "departure",
        status: "boarded",
        occurredAt: nowDate().toISOString(),
        syncStatus: "pending",
      },
    ],
  });
  vi.mocked(listOfflineManifests).mockResolvedValue([pending]);
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({ error: "authentication_required" }, { status: 401 }),
  );

  render(<OfflineManifestView />);

  const signIn = await screen.findByRole("link", { name: "Sign in" });
  expect(signIn).toHaveAttribute("href", "/sign-in?callbackUrl=%2Foffline-manifest");
  expect(screen.getByText("Sign in to send 1 roll-call mark.")).toBeInTheDocument();
  expect(syncOfflineManifest).not.toHaveBeenCalled();
});
