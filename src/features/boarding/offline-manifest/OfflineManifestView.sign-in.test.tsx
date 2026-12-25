// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  listOfflineManifests,
  loadOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { nowDate } from "@/lib/time/clock";
import { navigateTo } from "@/test/client-navigation";
import { OfflineManifestView } from "./OfflineManifestView";
import { envelope, setOnline } from "./view-fixtures.test-support";

beforeEach(() => navigateTo("/offline-manifest"));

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
  offlineStoragePersistence: vi.fn().mockResolvedValue("persisted"),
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

const oneMark = () =>
  envelope("trip-1", "Two-Tank Reef", {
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

const refuseIdentity = () =>
  vi
    .mocked(fetch)
    .mockImplementation(async () =>
      Response.json({ error: "authentication_required" }, { status: 401 }),
    );

it("asks a signed-out phone to sign in to send its marks, not to find signal (mobile-dock-04)", async () => {
  vi.mocked(listOfflineManifests).mockResolvedValue([oneMark()]);
  refuseIdentity();

  render(<OfflineManifestView />);

  const signIn = await screen.findByRole("link", { name: "Sign in" });
  expect(signIn).toHaveAttribute("href", "/sign-in?callbackUrl=%2Foffline-manifest");
  expect(screen.getByText("Sign in to send 1 roll-call mark.")).toBeInTheDocument();
  expect(syncOfflineManifest).not.toHaveBeenCalled();
});

it.each([
  ["the open trip's own marks", oneMark, 1],
  ["nothing with no copy of the trip", () => null, 0],
])("counts %s when the phone's list cannot be read", async (_case, held, marks) => {
  navigateTo("/offline-manifest", "trip=trip-1");
  vi.mocked(listOfflineManifests).mockRejectedValue(new Error("storage closed"));
  vi.mocked(loadOfflineManifest).mockResolvedValue(held());
  refuseIdentity();

  render(<OfflineManifestView />);

  await screen.findByRole("heading", {
    level: 1,
    name: held() ? /Two-Tank Reef/ : /Nothing saved/,
  });
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.queryAllByText("Sign in to send 1 roll-call mark.")).toHaveLength(marks),
  );
  expect(syncOfflineManifest).not.toHaveBeenCalled();
});
