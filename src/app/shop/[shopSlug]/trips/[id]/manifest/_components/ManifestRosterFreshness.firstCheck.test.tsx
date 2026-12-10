// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { __resetForTests as resetManifestRereadForTests } from "@/components/manifest-stale-generation";
import { ManifestRosterFreshness } from "./ManifestRosterFreshness";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const copy = { unconfirmed: "Guest list not checked lately", confirmed: "Guest list checked" };
const props = {
  historyScope: "scope",
  readCompletedAt: 1_794_581_040_000,
  readCompletedLabel: "read completed",
  tripId: "trip-first-check",
  renderId: "first",
  copy,
};
const line = () => document.querySelector("[data-roster-freshness]");

afterEach(() => {
  cleanup();
  resetManifestRereadForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps the unchecked line unseen until the first check answers, then shows it if none does", async () => {
  vi.useFakeTimers();
  render(<ManifestRosterFreshness {...props} />);
  expect(line()).toHaveAttribute("data-roster-freshness", "checking");
  expect(line()).toHaveClass("invisible");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(line()).toHaveAttribute("data-roster-freshness", "unconfirmed");
  expect(line()).not.toHaveClass("invisible");
});

it("shows the unchecked line at once on a device that is offline", () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  render(<ManifestRosterFreshness {...props} />);
  expect(screen.getByRole("status")).toHaveAttribute("data-roster-freshness", "unconfirmed");
});
