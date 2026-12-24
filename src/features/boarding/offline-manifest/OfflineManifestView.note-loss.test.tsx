// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acknowledgeDiscardedOfflineRecords,
  listOfflineManifests,
  loadOfflineManifest,
  readDiscardedOfflineRecords,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo } from "@/test/client-navigation";
import { OfflineManifestView } from "./OfflineManifestView";
import { envelope, FROZEN_MS, identityResponse, setOnline } from "./view-fixtures.test-support";

const staff = staffTranslator("en-US");

vi.mock("@/features/boarding/offline", async () => ({
  offlineStoragePersistence: vi.fn().mockResolvedValue(undefined),
  OfflineManifestError: (
    await vi.importActual<typeof import("@/features/boarding/offline")>(
      "@/features/boarding/offline",
    )
  ).OfflineManifestError,
  appendOfflineArrival: vi.fn(),
  appendOfflineRollCall: vi.fn(),
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  listOfflineManifests: vi.fn(),
  loadOfflineManifest: vi.fn(),
  purgeOfflineManifestsExceptShop: vi.fn().mockResolvedValue([]),
  syncOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
  readDiscardedOfflineRecords: vi.fn().mockResolvedValue([]),
  acknowledgeDiscardedOfflineRecords: vi.fn().mockResolvedValue(undefined),
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
}));

beforeEach(() => {
  navigateTo("/offline-manifest");
  setOnline(true);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => identityResponse("blue-mantis")),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("OfflineManifestView note-loss status", () => {
  it("does not call current snapshots all up to date when a saved note was removed", async () => {
    const saved = envelope("trip-loss", "Synthetic saved trip");
    saved.events = [
      {
        clientEventId: "loss-roll-call",
        snapshotId: "snap-trip-loss",
        snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
        tripId: "trip-loss",
        bookingId: "booking-12345678",
        checkpoint: "departure",
        status: "boarded",
        note: null,
        occurredAt: new Date(FROZEN_MS).toISOString(),
        syncStatus: "applied",
        noteDisposition: "discarded_erasure_cutoff",
      },
    ];
    vi.mocked(listOfflineManifests).mockResolvedValue([saved]);

    const rendered = render(<OfflineManifestView />);

    expect(
      await screen.findByText(/Notes typed offline were taken off these marks/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.list.freshnessAllCurrent")),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.reconcile.listAllCaughtUp")),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Saved trip .*Diver record 12345678/)).toBeInTheDocument();

    rendered.unmount();
    setOnline(false);
    render(<OfflineManifestView />);
    expect(
      await screen.findByText(/Notes typed offline were taken off these marks/),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.list.freshnessAllCurrent")),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.reconcile.listAllCaughtUp")),
    ).not.toBeInTheDocument();
  });

  it("keeps note loss ahead of all-up-to-date copy after a partial sync", async () => {
    const queued = envelope("trip-partial-loss", "Synthetic partial sync", {
      events: [
        {
          clientEventId: "pending-one",
          snapshotId: "snap-trip-partial-loss",
          snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
          tripId: "trip-partial-loss",
          bookingId: "booking-87654321",
          checkpoint: "departure",
          status: "boarded",
          occurredAt: new Date(FROZEN_MS).toISOString(),
          syncStatus: "pending",
        },
      ],
    });
    const partiallySynced = envelope("trip-partial-loss", "Synthetic partial sync", {
      events: [
        {
          ...queued.events[0],
          syncStatus: "applied",
          note: null,
          noteDisposition: "discarded_erasure_cutoff",
        },
        {
          ...queued.events[0],
          clientEventId: "pending-two",
          note: null,
          syncStatus: "pending",
        },
      ],
    });
    vi.mocked(listOfflineManifests).mockResolvedValue([queued]);
    vi.mocked(syncOfflineManifest).mockResolvedValue(partiallySynced);

    render(<OfflineManifestView />);

    expect(
      await screen.findByText(/Notes typed offline were taken off these marks/),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(staff("trips.offlineManifestManager.reconcilePendingOne")),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.list.freshnessAllCurrent")),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(staff("shared.offlineManifest.reconcile.listAllCaughtUp")),
    ).not.toBeInTheDocument();
  });

  it("keeps the selected trip's own loss notice after verifying its shop", async () => {
    navigateTo("/offline-manifest", { trip: "trip-own-loss" });
    const saved = envelope("trip-own-loss", "Synthetic own-shop trip");
    saved.events = [
      {
        clientEventId: "own-loss-roll-call",
        snapshotId: "snap-trip-own-loss",
        snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
        tripId: "trip-own-loss",
        bookingId: "booking-12345678",
        checkpoint: "departure",
        status: "boarded",
        note: null,
        occurredAt: new Date(FROZEN_MS).toISOString(),
        syncStatus: "applied",
        noteDisposition: "discarded_erasure_cutoff",
      },
    ];
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);

    expect(
      await screen.findByText(/Notes typed offline were taken off these marks/),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Synthetic own-shop trip" })).toBeInTheDocument();
    expect(
      screen.getByText(staff("shared.offlineManifest.freshnessPill.currentOnlineWithNoteLoss")),
    ).toBeInTheDocument();
    expect(screen.queryByText("Everything’s sent.")).not.toBeInTheDocument();
  });
});

describe("OfflineManifestView — reporting offline changes the ceiling threw away", () => {
  const discarded = [
    {
      noticeId: "notice-trip-9",
      tripId: "trip-9",
      tripTitle: "Morning Two-Tank",
      shopName: "Reef Runners",
      shopSlug: "blue-mantis",
      pendingEvents: 2,
      discardedAt: new Date(FROZEN_MS).toISOString(),
    },
  ];

  beforeEach(() => {
    vi.mocked(readDiscardedOfflineRecords).mockResolvedValue([]);
  });

  it("says what was lost, and for which trip, on the list branch", async () => {
    vi.mocked(listOfflineManifests).mockResolvedValue([]);
    vi.mocked(readDiscardedOfflineRecords).mockResolvedValue(discarded);

    render(<OfflineManifestView />);

    expect(
      await screen.findByText(staff("shared.offlineManifest.discarded.heading")),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Reef Runners · Morning Two-Tank · 2 offline changes lost"),
    ).toBeInTheDocument();
    expect(screen.getByText(/These changes never reached DiveDay/)).toBeInTheDocument();
    expect(screen.queryByText(/roll-call/)).not.toBeInTheDocument();
  });

  it("says it on the single-trip branch too, wherever the captain happens to look", async () => {
    navigateTo("/offline-manifest", { trip: "trip-1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope("trip-1", "Two-Tank Reef"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
    vi.mocked(readDiscardedOfflineRecords).mockResolvedValue(discarded);

    render(<OfflineManifestView />);

    expect(
      await screen.findByText(staff("shared.offlineManifest.discarded.heading")),
    ).toBeInTheDocument();
  });

  it("stays put until a human acknowledges it", async () => {
    vi.mocked(listOfflineManifests).mockResolvedValue([]);
    vi.mocked(readDiscardedOfflineRecords).mockResolvedValue(discarded);

    render(<OfflineManifestView />);
    const notice = await screen.findByText(staff("shared.offlineManifest.discarded.heading"));
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(notice).toBeInTheDocument();

    screen.getByRole("button", { name: "Got it" }).click();

    await waitFor(() => expect(acknowledgeDiscardedOfflineRecords).toHaveBeenCalled());
    expect(
      screen.queryByText(staff("shared.offlineManifest.discarded.heading")),
    ).not.toBeInTheDocument();
  });

  it("acknowledges only the verified shop's visible notice", async () => {
    const ownNotice = {
      ...discarded[0],
      noticeId: "notice-own-loss",
      tripId: "trip-own-loss",
      tripTitle: "Own shop trip",
      shopName: "Blue Mantis Divers",
      shopSlug: "blue-mantis",
    };
    const unseenOtherShopNotice = {
      ...discarded[0],
      noticeId: "notice-other-loss",
      tripId: "trip-other-loss",
      tripTitle: "Other shop trip",
      shopName: "Reef Runners",
      shopSlug: "reef-runners",
    };
    vi.mocked(listOfflineManifests).mockResolvedValue([]);
    vi.mocked(readDiscardedOfflineRecords).mockResolvedValue([ownNotice, unseenOtherShopNotice]);

    render(<OfflineManifestView />);

    expect(
      await screen.findByText("Blue Mantis Divers · Own shop trip · 2 offline changes lost"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Reef Runners · Other shop trip/)).not.toBeInTheDocument();

    screen.getByRole("button", { name: "Got it" }).click();

    await waitFor(() =>
      expect(acknowledgeDiscardedOfflineRecords).toHaveBeenCalledWith([ownNotice]),
    );
  });

  it("says nothing when nothing has been thrown away", async () => {
    vi.mocked(listOfflineManifests).mockResolvedValue([envelope("trip-1", "Two-Tank Reef")]);

    render(<OfflineManifestView />);

    await screen.findByText("Two-Tank Reef");
    expect(
      screen.queryByText(staff("shared.offlineManifest.discarded.heading")),
    ).not.toBeInTheDocument();
  });
});
