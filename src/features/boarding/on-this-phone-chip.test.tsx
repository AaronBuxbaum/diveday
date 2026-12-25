// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import {
  envelope,
  FROZEN_MS,
} from "@/features/boarding/offline-manifest/view-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { OnThisPhoneChip } from "./on-this-phone-chip";

vi.mock("@/lib/time/clock", async (importOriginal) => {
  const clock = await importOriginal<typeof import("@/lib/time/clock")>();
  return { ...clock, nowDate: vi.fn(clock.nowDate) };
});
vi.mock("@/features/boarding/offline", () => ({
  loadOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
}));

const t = staffTranslator("en-US");
const NOT_SAVED = t("shared.offlineManifest.onThisPhone.notSaved");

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
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" t={t} />);
    const chip = await screen.findByText(/^On this phone · 9:20\sAM$/);
    expect(chip.className).toContain("text-success-strong");
  });

  it("turns amber once the copy is no longer current", async () => {
    const saved = envelope("trip-1", "Two-Tank Reef", { savedAt: iso(FROZEN_MS - 2 * HOUR) });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" t={t} />);
    const chip = await screen.findByText(/^On this phone · 7:30\sAM$/);
    expect(chip.className).toContain("text-warning-strong");
    expect(chip.className).not.toContain("success");
  });

  it("says a stale copy is old, in danger ink, with its date when not saved today", async () => {
    const saved = envelope("trip-1", "Two-Tank Reef", { savedAt: iso(FROZEN_MS - 26 * HOUR) });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" t={t} />);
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
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" t={t} />);
    const chip = await screen.findByText(/^Expired on this phone · 9:20\sAM$/);
    expect(chip.className).toContain("text-danger");
    expect(chip.className).not.toContain("success");
  });

  it("warns when the boat is not on this phone", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" t={t} />);
    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
  });

  it("warns when the phone's store cannot be read", async () => {
    vi.mocked(loadOfflineManifest).mockRejectedValue(new Error("storage refused"));
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" t={t} />);
    expect(await screen.findByText(NOT_SAVED)).toBeInTheDocument();
  });

  it("re-reads when this boat's copy changes, and only this boat's", async () => {
    let notify: (tripId: string) => void = () => {};
    vi.mocked(subscribeOfflineManifestChanges).mockImplementation((listener) => {
      notify = (tripId) => listener(tripId, { origin: "same-document", reason: "snapshot" });
      return () => {};
    });
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" t={t} />);
    await screen.findByText(NOT_SAVED);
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
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" t={t} />,
    );
    unmount();
    finish(null);
    await Promise.resolve();
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
  });

  it("keeps the newest answer when an older read lands late", async () => {
    let notify: () => void = () => {};
    vi.mocked(subscribeOfflineManifestChanges).mockImplementation((listener) => {
      notify = () => listener("trip-1", { origin: "same-document", reason: "snapshot" });
      return () => {};
    });
    let finishOlder: (value: null) => void = () => {};
    vi.mocked(loadOfflineManifest)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOlder = resolve;
        }),
      )
      .mockResolvedValue(
        envelope("trip-1", "Two-Tank Reef", { savedAt: "2026-07-21T13:20:00.000Z" }),
      );
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" t={t} />);
    act(() => notify());
    await screen.findByText(/^On this phone · 9:20\sAM$/);
    await act(async () => finishOlder(null));
    expect(screen.queryByText(NOT_SAVED)).toBeNull();
  });

  it("ages while the card sits open", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      envelope("trip-1", "Two-Tank Reef", {
        savedAt: iso(FROZEN_MS - 10 * 60 * 1000),
        expiresAt: iso(FROZEN_MS + 30 * 1000),
      }),
    );
    render(<OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="America/New_York" t={t} />);
    await screen.findByText(/^On this phone/);
    vi.mocked(nowDate).mockReturnValue(new Date(FROZEN_MS + 60 * 1000));
    await act(() => vi.advanceTimersByTimeAsync(60 * 1000));
    expect(screen.getByText(/^Expired on this phone/)).toBeInTheDocument();
    vi.mocked(nowDate).mockReset();
    vi.useRealTimers();
  });

  it("says nothing on a desk computer", async () => {
    onPhone(false);
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    const interval = vi.spyOn(globalThis, "setInterval");
    const { container } = render(
      <OnThisPhoneChip tripId="trip-1" locale="en-US" timeZone="UTC" t={t} />,
    );
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
    expect(loadOfflineManifest).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
    interval.mockRestore();
  });
});
