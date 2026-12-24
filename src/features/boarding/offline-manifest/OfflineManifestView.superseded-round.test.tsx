// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  listOfflineManifests,
  loadOfflineManifest,
  OfflineManifestError,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo } from "@/test/client-navigation";
import { OfflineManifestView } from "./OfflineManifestView";
import { FROZEN_MS, identityResponse, richEnvelope, setOnline } from "./view-fixtures.test-support";

const staff = staffTranslator("en-US");

vi.mock("@/features/boarding/offline", async () => ({
  offlineStoragePersistence: vi.fn().mockResolvedValue(undefined),
  OfflineManifestError: (
    await vi.importActual<typeof import("@/features/boarding/offline")>(
      "@/features/boarding/offline",
    )
  ).OfflineManifestError,
  acknowledgeDiscardedOfflineRecords: vi.fn().mockResolvedValue(undefined),
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
  loadOfflineManifest: vi.fn(),
  listOfflineManifests: vi.fn(),
  purgeOfflineManifestsExceptShop: vi.fn().mockResolvedValue([]),
  readDiscardedOfflineRecords: vi.fn().mockResolvedValue([]),
  syncOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  navigateTo("/offline-manifest", "trip=trip-1");
  setOnline(true);
  vi.mocked(loadOfflineManifest).mockReset();
  vi.mocked(listOfflineManifests).mockReset();
  vi.mocked(listOfflineManifests).mockResolvedValue([]);
  vi.mocked(syncOfflineManifest).mockReset();
  vi.stubGlobal("fetch", vi.fn());
});

async function routineStatus() {
  const deck = await screen.findByRole("region", { name: "Roll call" });
  const status = deck.querySelector<HTMLDivElement>(':scope > div[role="status"]');
  if (!status) throw new Error("Expected the routine Deck delivery status");
  expect(status).toBeVisible();
  return within(status);
}

function syncInFlight() {
  const saved = richEnvelope("trip-1");
  saved.events.push({
    clientEventId: "round-pending-event",
    snapshotId: saved.snapshot.snapshotId,
    snapshotSavedAt: saved.snapshot.savedAt,
    tripId: "trip-1",
    bookingId: "synthetic-booking",
    checkpoint: "departure",
    status: "boarded",
    occurredAt: new Date(FROZEN_MS).toISOString(),
    note: null,
    syncStatus: "pending",
  });
  vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
  vi.mocked(listOfflineManifests).mockResolvedValue([saved]);
  const syncs: { reject: (error: Error) => void }[] = [];
  vi.mocked(syncOfflineManifest).mockImplementation(
    () => new Promise((_, reject) => syncs.push({ reject })),
  );
  const identity = { answer: async () => identityResponse("blue-mantis"), lookups: 0 };
  vi.mocked(fetch).mockImplementation(async (input) => {
    if (String(input) !== "/api/offline-manifests/identity") return new Response(null);
    identity.lookups += 1;
    return identity.answer();
  });
  return { saved, syncs, identity };
}

async function openDana() {
  await screen.findByRole("region", { name: "Roll call" });
  fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
  fireEvent.click(screen.getByRole("button", { name: "Dana Divemaster" }));
  expect(screen.getByRole("heading", { name: "Dana Divemaster" })).toBeVisible();
}

function expectDanaStillOpen() {
  expect(screen.getByRole("heading", { name: "Dana Divemaster" })).toBeVisible();
  expect(
    screen.queryByRole("heading", {
      name: staff("shared.offlineManifest.single.tenantChangedHeading"),
    }),
  ).not.toBeInTheDocument();
}

it("keeps the open diver on screen when signal returns while a sync is in flight (issue #5475)", async () => {
  const { syncs, identity } = syncInFlight();
  render(<OfflineManifestView />);
  await openDana();
  await waitFor(() => expect(syncs).toHaveLength(1));

  let answer: (response: Response) => void = () => {};
  identity.answer = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  const lookups = identity.lookups;
  await act(async () => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(identity.lookups).toBe(lookups + 1));
  await act(async () => syncs[0]?.reject(new OfflineManifestError("round_superseded")));
  expectDanaStillOpen();

  await act(async () => answer(identityResponse("blue-mantis")));
  await waitFor(() => expect(syncs).toHaveLength(2));
  expectDanaStillOpen();
  expect(identity.lookups).toBe(lookups + 1);
});

it("hides the open diver once the newer round answers another shop", async () => {
  const { saved, syncs, identity } = syncInFlight();
  render(<OfflineManifestView />);
  await openDana();
  await waitFor(() => expect(syncs).toHaveLength(1));

  identity.answer = async () => identityResponse("reef-runners");
  await act(async () => syncs[0]?.reject(new OfflineManifestError("round_superseded")));
  expect(
    await screen.findByRole("heading", {
      name: staff("shared.offlineManifest.single.removedOtherShopHeading"),
    }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Dana Divemaster")).not.toBeInTheDocument();
  expect(syncs).toHaveLength(1);
  expect(saved.events[0]?.syncStatus).toBe("pending");
});

it("asks which shop is signed in again when another tab began the newer round, and sends again", async () => {
  const { syncs, identity } = syncInFlight();
  render(<OfflineManifestView />);
  await openDana();
  await waitFor(() => expect(syncs).toHaveLength(1));

  const lookups = identity.lookups;
  await act(async () => syncs[0]?.reject(new OfflineManifestError("round_superseded")));
  await waitFor(() => expect(syncs).toHaveLength(2));
  expect(identity.lookups).toBeGreaterThan(lookups);
  expectDanaStillOpen();
});

it("stops when tabs keep starting newer rounds, and sends again on the next look", async () => {
  const { syncs } = syncInFlight();
  vi.mocked(syncOfflineManifest).mockImplementation(async () => {
    syncs.push({ reject: () => {} });
    throw new OfflineManifestError("round_superseded");
  });
  render(<OfflineManifestView />);
  await openDana();
  expect(
    await (await routineStatus()).findByText(
      staff("trips.offlineManifestManager.reconcilePendingOne"),
    ),
  ).toBeVisible();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  const settled = syncs.length;
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(syncs).toHaveLength(settled);
  expect(settled).toBeLessThan(8);
  expectDanaStillOpen();

  await act(async () => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(syncs.length).toBeGreaterThan(settled));
  expectDanaStillOpen();
});

it("hides the open diver when a check after repeated newer rounds answers another shop", async () => {
  const { syncs, identity } = syncInFlight();
  vi.mocked(syncOfflineManifest).mockImplementation(async () => {
    syncs.push({ reject: () => {} });
    throw new OfflineManifestError("round_superseded");
  });
  render(<OfflineManifestView />);
  await openDana();
  await (await routineStatus()).findByText(
    staff("trips.offlineManifestManager.reconcilePendingOne"),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));

  identity.answer = async () => identityResponse("reef-runners");
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(
    await screen.findByRole("heading", {
      name: staff("shared.offlineManifest.single.removedOtherShopHeading"),
    }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Dana Divemaster")).not.toBeInTheDocument();
});

it("says it couldn't reach DiveDay when the fresh check gets no answer, and keeps the diver open", async () => {
  const { syncs, identity } = syncInFlight();
  render(<OfflineManifestView />);
  await openDana();
  await waitFor(() => expect(syncs).toHaveLength(1));

  identity.answer = async () => {
    throw new Error("identity lookup unavailable");
  };
  await act(async () => syncs[0]?.reject(new OfflineManifestError("round_superseded")));
  expect((await routineStatus()).getByText(/Couldn’t reach DiveDay/)).toBeVisible();
  expectDanaStillOpen();
  expect(syncs).toHaveLength(1);
});

it("still hides the roster at once on a server refusal after a superseded round", async () => {
  const { syncs, identity } = syncInFlight();
  render(<OfflineManifestView />);
  await openDana();
  await waitFor(() => expect(syncs).toHaveLength(1));
  await act(async () => syncs[0]?.reject(new OfflineManifestError("round_superseded")));
  await waitFor(() => expect(syncs).toHaveLength(2));

  identity.answer = async () => {
    throw new Error("identity lookup unavailable");
  };
  await act(async () => syncs[1]?.reject(new OfflineManifestError("shop_changed")));
  expect(
    await screen.findByRole("heading", {
      name: staff("shared.offlineManifest.single.tenantChangedHeading"),
    }),
  ).toBeInTheDocument();
  expect(screen.queryByText("Dana Divemaster")).not.toBeInTheDocument();
});

it("keeps the saved list on screen when a newer round takes one trip's write", async () => {
  navigateTo("/offline-manifest");
  const { syncs, identity } = syncInFlight();
  render(<OfflineManifestView />);
  await waitFor(() => expect(syncs.length).toBeGreaterThan(0));
  const [lookups, sent] = [identity.lookups, syncs.length];

  await act(async () => {
    for (const { reject } of syncs.slice(0, sent)) {
      reject(new OfflineManifestError("round_superseded"));
    }
  });
  expect(screen.getByRole("heading", { name: "Saved on this device" })).toBeInTheDocument();
  expect(screen.queryAllByRole("link").length).toBeGreaterThan(0);
  await waitFor(() => expect(syncs.length).toBeGreaterThan(sent));
  expect(identity.lookups).toBeGreaterThan(lookups);
});
