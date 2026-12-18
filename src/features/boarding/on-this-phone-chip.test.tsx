// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import {
  envelope,
  FROZEN_MS,
} from "@/features/boarding/offline-manifest/view-fixtures.test-support";
import { OnThisPhoneChip } from "./on-this-phone-chip";

vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
}));

const words = {
  saved: "On this phone · {time}",
  stale: "Old copy on this phone · {time}",
  expired: "Expired on this phone · {time}",
  notSaved: "Not on this phone yet",
};

const HOUR = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

function onPhone(coarse: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: coarse, addEventListener: () => {}, removeEventListener: () => {} })),
  );
}

beforeEach(() => onPhone(true));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("OnThisPhoneChip (mobile-dock-06)", () => {
  it("says the boat is on this phone and when it was saved, in green", async () => {
    // The frozen clock is 9:30 AM in New York; saved ten minutes before.
    const saved = envelope("trip-1", "Two-Tank Reef", { savedAt: "2026-07-21T13:20:00.000Z" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" words={words} />,
    );
    const chip = await screen.findByText(/^On this phone · 9:20\sAM$/);
    expect(chip.className).toContain("text-success-strong");
  });

  it("turns amber once the copy is no longer current", async () => {
    const saved = envelope("trip-1", "Two-Tank Reef", { savedAt: iso(FROZEN_MS - 2 * HOUR) });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" words={words} />,
    );
    const chip = await screen.findByText(/^On this phone · 7:30\sAM$/);
    expect(chip.className).toContain("text-warning-strong");
    expect(chip.className).not.toContain("success");
  });

  it("says a stale copy is old, in danger ink, with its date when not saved today", async () => {
    const saved = envelope("trip-1", "Two-Tank Reef", { savedAt: iso(FROZEN_MS - 26 * HOUR) });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" words={words} />,
    );
    const chip = await screen.findByText(/^Old copy on this phone · Jul 20, 7:30\sAM\sEDT$/);
    expect(chip.className).toContain("text-danger");
    expect(chip.className).not.toContain("success");
  });

  it("says an expired copy kept only for a pending roll-call mark is expired, never green", async () => {
    const saved = envelope("trip-1", "Two-Tank Reef", {
      savedAt: iso(FROZEN_MS - 10 * 60 * 1000),
      expiresAt: iso(FROZEN_MS - 60 * 1000),
      events: [
        {
          clientEventId: "evt-1",
          snapshotId: "snap-trip-1",
          snapshotSavedAt: iso(FROZEN_MS - 10 * 60 * 1000),
          tripId: "trip-1",
          bookingId: "diver-priya",
          checkpoint: "departure",
          status: "boarded",
          occurredAt: iso(FROZEN_MS - 5 * 60 * 1000),
          syncStatus: "pending",
        },
      ],
    });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" words={words} />,
    );
    const chip = await screen.findByText(/^Expired on this phone · 9:20\sAM$/);
    expect(chip.className).toContain("text-danger");
    expect(chip.className).not.toContain("success");
  });

  it("warns when the boat is not on this phone", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" words={words} />);
    expect(await screen.findByText("Not on this phone yet")).toBeInTheDocument();
  });

  it("warns when the phone's store cannot be read", async () => {
    vi.mocked(loadOfflineManifest).mockRejectedValue(new Error("storage refused"));
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" words={words} />);
    expect(await screen.findByText("Not on this phone yet")).toBeInTheDocument();
  });

  it("re-reads when this boat's copy changes, and only this boat's", async () => {
    let notify: (tripId: string) => void = () => {};
    vi.mocked(subscribeOfflineManifestChanges).mockImplementation((listener) => {
      notify = (tripId) => listener(tripId, { origin: "same-document", reason: "snapshot" });
      return () => {};
    });
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" words={words} />,
    );
    await screen.findByText("Not on this phone yet");
    expect(loadOfflineManifest).toHaveBeenCalledTimes(1);

    notify("trip-2");
    expect(loadOfflineManifest).toHaveBeenCalledTimes(1);

    vi.mocked(loadOfflineManifest).mockResolvedValue(
      envelope("trip-1", "Two-Tank Reef", { savedAt: "2026-07-21T13:20:00.000Z" }),
    );
    notify("trip-1");
    expect(await screen.findByText(/^On this phone · 9:20\sAM$/)).toBeInTheDocument();
    expect(loadOfflineManifest).toHaveBeenCalledTimes(2);
  });

  it("drops a read that lands after the chip has gone", async () => {
    let finish: (value: null) => void = () => {};
    vi.mocked(loadOfflineManifest).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { unmount } = render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" words={words} />,
    );
    unmount();
    finish(null);
    await Promise.resolve();
    expect(screen.queryByText("Not on this phone yet")).toBeNull();
  });

  it("says nothing on a desk computer", async () => {
    onPhone(false);
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    const { container } = render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" words={words} />,
    );
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
    expect(loadOfflineManifest).not.toHaveBeenCalled();
  });
});
