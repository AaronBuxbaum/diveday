// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOfflineManifest } from "@/lib/offline-manifest-store";
import { OnThisPhoneChip } from "./OnThisPhoneChip";
import { envelope } from "./view-fixtures";

vi.mock("@/lib/offline-manifest-store", () => ({
  loadOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
}));

const words = { saved: "On this phone · {time}", notSaved: "Not on this phone yet" };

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
  it("says the boat is on this phone and when it was saved", async () => {
    const saved = envelope("trip-1", "Two-Tank Reef", { savedAt: "2026-08-01T11:42:00.000Z" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" words={words} />,
    );
    expect(await screen.findByText(/^On this phone · 7:42\sAM$/)).toBeInTheDocument();
  });

  it("warns when the boat is not on this phone", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" words={words} />);
    expect(await screen.findByText("Not on this phone yet")).toBeInTheDocument();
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
