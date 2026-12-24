// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOfflineManifest } from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo } from "@/test/client-navigation";
import { OfflineManifestView } from "./OfflineManifestView";

const staff = staffTranslator("en-US");

beforeEach(() => navigateTo("/offline-manifest", { trip: "trip-1" }));

vi.mock("@/features/boarding/offline", async () => ({
  OfflineManifestError: (
    await vi.importActual<typeof import("@/features/boarding/offline")>(
      "@/features/boarding/offline",
    )
  ).OfflineManifestError,
  appendOfflineArrival: vi.fn(),
  appendOfflineRollCall: vi.fn(),
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  listOfflineManifests: vi.fn().mockResolvedValue([]),
  loadOfflineManifest: vi.fn(),
  purgeOfflineManifestsExceptShop: vi.fn().mockResolvedValue([]),
  syncOfflineManifest: vi.fn(),
  readDiscardedOfflineRecords: vi.fn().mockResolvedValue([]),
  acknowledgeDiscardedOfflineRecords: vi.fn().mockResolvedValue(undefined),
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/**
 * **A saved copy that cannot be opened**. A captain with no
 * signal reads the heading first. When the store read throws, a copy may well
 * exist; "nothing saved" would send them to memory instead of a reload or the
 * printed manifest.
 */
describe("OfflineManifestView — a saved copy that cannot be opened", () => {
  it("says the saved copy could not be opened, never that nothing was saved", async () => {
    vi.mocked(loadOfflineManifest).mockRejectedValue(new Error("decrypt failed"));

    render(<OfflineManifestView />);

    expect(
      await screen.findByRole("heading", {
        name: staff("shared.offlineManifest.single.readFailedHeading"),
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.single.emptyHeading")),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(staff("shared.offlineManifest.single.readFailedHint")),
    ).toBeInTheDocument();
    // The error line is kept, not hidden.
    expect(screen.getByRole("status")).toHaveTextContent(
      "This device couldn’t open its saved manifest.",
    );
  });

  it("keeps the plain empty state when the read succeeds and finds nothing", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);

    expect(
      await screen.findByRole("heading", {
        name: staff("shared.offlineManifest.single.emptyHeading"),
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.single.readFailedHeading")),
    ).not.toBeInTheDocument();
  });
});
