// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadOfflineManifest, selectOfflineRollCallDay } from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { navigateTo } from "@/test/client-navigation";
import { OfflineManifestView } from "./OfflineManifestView";
import { envelope, setOnline } from "./view-fixtures.test-support";

vi.mock("@/features/boarding/offline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/boarding/offline")>()),
  listOfflineManifests: vi.fn().mockResolvedValue([]),
  loadOfflineManifest: vi.fn(),
  selectOfflineRollCallDay: vi.fn(),
}));

beforeEach(() => {
  navigateTo("/offline-manifest", "trip=trip-1");
  setOnline(false);
});
afterEach(cleanup);

it("shows the day the crew picked before the phone has saved the choice", async () => {
  const saved = envelope("trip-1", "Two-Tank Reef");
  saved.snapshot.rollCallMeetingDay = 0;
  saved.snapshot.rollCallMeetingDays = [
    { startsAt: "2026-08-01T13:00:00.000Z", endsAt: "2026-08-01T16:00:00.000Z" },
    { startsAt: "2026-08-02T13:00:00.000Z", endsAt: "2026-08-02T16:00:00.000Z" },
  ];
  vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
  vi.mocked(selectOfflineRollCallDay).mockReturnValue(new Promise(() => {}));
  render(<OfflineManifestView />);
  const label = offlineManifestTranslator("en-US")("manifest.conflicts.meetingDay");
  const day = await screen.findByLabelText(label);
  expect(day).toHaveValue("0");
  fireEvent.change(day, { target: { value: "1" } });
  expect(day).toHaveValue("1");
  expect(selectOfflineRollCallDay).toHaveBeenCalledWith("trip-1", 1);
});
