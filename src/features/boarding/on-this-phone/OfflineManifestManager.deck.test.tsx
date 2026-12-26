// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeckFlow } from "@/features/boarding/manifest-deck/DeckFlow";
import { savedCopy } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { serverMarkup, wake } from "@/test/server-markup";
import { OfflineManifestManager } from "./OfflineManifestManager";
import type { useOfflineManifestSync } from "./use-offline-manifest-sync";

type SyncState = ReturnType<typeof useOfflineManifestSync>;
const sync = vi.hoisted((): { state: SyncState | null } => ({ state: null }));
vi.mock("./use-offline-manifest-sync", () => ({ useOfflineManifestSync: () => sync.state }));
afterEach(cleanup);

function setup({ pending = false, message = "" } = {}) {
  const saved = savedCopy();
  saved.snapshot.savedAt = nowDate().toISOString();
  if (pending)
    saved.events.push({
      clientEventId: "queued",
      snapshotId: saved.snapshot.snapshotId,
      snapshotSavedAt: saved.snapshot.savedAt,
      bookingId: "b-priya",
      tripId: "trip-1",
      checkpoint: "departure",
      status: "boarded",
      occurredAt: nowDate().toISOString(),
      syncStatus: "pending",
    });
  sync.state = { tripId: "trip-1", saved, message, busy: false, settled: true, refresh: vi.fn() };
  const t = staffTranslator("en-US");
  return render(
    <DeckFlow
      people={[]}
      t={t}
      checkpoint="Departure"
      progress="0 of 0"
      complete={false}
      locale="en-US"
      timeZone="America/New_York"
      details={<OfflineManifestManager t={t} payload={saved.snapshot} locale="en-US" />}
    />,
  );
}

describe("Deck compact device problems", () => {
  it("keeps healthy device details silent in the routine", () => {
    const { container } = setup();
    expect(container.querySelector("[data-deck-device-status]")).toBeNull();
  });
  it("lifts pending delivery out of the closed Details disclosure", async () => {
    const { container } = setup({ pending: true });
    await waitFor(() => expect(container.querySelector("[data-deck-device-status]")).toBeVisible());
    expect(container.querySelector("[data-deck-device-status]")).toHaveTextContent(
      /pending|waiting|send/i,
    );
  });
  it("keeps a failed sync visible in the routine", async () => {
    setup({ message: "Sync could not reach DiveDay" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Sync could not reach DiveDay" })).toBeVisible(),
    );
  });
});

it("waits for the page's code before it offers to save the copy again", async () => {
  const saved = savedCopy();
  sync.state = {
    tripId: "trip-1",
    saved,
    message: "",
    busy: false,
    settled: true,
    refresh: vi.fn(),
  };
  const t = staffTranslator("en-US");
  const ui = <OfflineManifestManager t={t} payload={saved.snapshot} locale="en-US" />;
  const page = serverMarkup(ui);
  const name = t("trips.offlineManifestManager.refreshNowLabel");
  const button = within(page).getByRole("button", { name, hidden: true });
  expect(button).toBeDisabled();
  await wake(page, ui);
  expect(within(page).getByRole("button", { name, hidden: true })).toBeEnabled();
});
