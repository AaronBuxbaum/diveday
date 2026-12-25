// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadOfflineManifest,
  OfflineManifestError,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import { type TripSyncResult, useReconcileOnce } from "./use-reconcile-once";
import { envelope, setOnline } from "./view-fixtures.test-support";

vi.mock("@/features/boarding/offline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/boarding/offline")>()),
  loadOfflineManifest: vi.fn(),
  syncOfflineManifest: vi.fn(),
}));

const load = vi.mocked(loadOfflineManifest);
const sync = vi.mocked(syncOfflineManifest);
const t = offlineManifestTranslator("en-US");
const SHOP = "blue-mantis";
const held = envelope("trip-1", "Reef", { events: [anOfflineRollCallEvent()] });
const sent = envelope("trip-1", "Reef");
const say = (key: "allCaughtUp" | "reachError" | "syncPaused") =>
  t(`shared.offlineManifest.reconcile.${key}`);
const waiting = t("shared.offlineManifest.reconcile.pendingWaiting", { count: 1 });

beforeEach(() => {
  load.mockReset().mockResolvedValue(held);
  sync.mockReset().mockResolvedValue(sent);
  setOnline(true);
});
afterEach(cleanup);

/** The status line as the crew reads it, with every seam the hook reports through. */
function mount({
  tripId = "trip-1",
  slug = SHOP,
  signedOut = false,
  message = "",
  list = null,
  inventoryReady = true,
  superseded = "verifying",
}: {
  tripId?: string;
  slug?: string | null;
  signedOut?: boolean;
  message?: string;
  list?: OfflineManifestEnvelope[] | null;
  inventoryReady?: boolean;
  superseded?: "verifying" | "waiting";
} = {}) {
  const screen = { message };
  const lastTripSyncRef: { current: TripSyncResult | null } = {
    current: { tripId: "trip-1", shopSlug: SHOP, envelope: held },
  };
  const props = {
    tripId,
    t,
    resolveTenant: vi.fn(async () => slug),
    signedOutRef: { current: signedOut },
    noteSignedOut: vi.fn(),
    tenantSlugRef: { current: slug },
    verifiedTenantSlugRef: { current: slug },
    lastTripSyncRef,
    selectedTripStorageRef: { current: { changeRevision: 0, readRequest: 0, reload: vi.fn() } },
    listRef: { current: list },
    handleTenantChanged: vi.fn(),
    tripInventoryReadyRef: { current: inventoryReady },
    getTenantRound: () => 4,
    verifyAgain: vi.fn(),
    onRoundSuperseded: vi.fn(() => superseded),
    onRoundLanded: vi.fn(),
    dispatchSaved: vi.fn(),
    setMessage: (next: string | ((before: string) => string)) => {
      screen.message = typeof next === "function" ? next(screen.message) : next;
    },
  };
  const { result } = renderHook(() => useReconcileOnce(props));
  return { props, screen, reconcile: result.current };
}

const refuses = (code: ConstructorParameters<typeof OfflineManifestError>[0]) =>
  sync.mockRejectedValue(new OfflineManifestError(code));

it("sends this trip's marks and shows the shop's answer", async () => {
  const { props, screen, reconcile } = mount();
  await reconcile();
  expect(sync).toHaveBeenCalledWith("trip-1", SHOP, 4, { refreshWhenQuiet: true });
  expect(props.onRoundLanded).toHaveBeenCalledTimes(1);
  expect(props.dispatchSaved).toHaveBeenCalledWith({ type: "loaded", envelope: sent });
  expect(props.lastTripSyncRef.current).toEqual({
    tripId: "trip-1",
    shopSlug: SHOP,
    envelope: sent,
  });
  expect(screen.message).toBe(say("allCaughtUp"));
});

it("does nothing without a trip or a signal", async () => {
  await mount({ tripId: "" }).reconcile();
  setOnline(false);
  await mount().reconcile();
  expect(load).not.toHaveBeenCalled();
});

it("says it could not reach the shop, unless the person is signed out", async () => {
  const lost = mount({ slug: null });
  await lost.reconcile();
  expect(lost.screen.message).toBe(say("reachError"));
  const out = mount({ slug: null, signedOut: true, message: say("allCaughtUp") });
  await out.reconcile();
  expect(out.screen.message).toBe("");
  expect(load).not.toHaveBeenCalled();
});

it("takes back 'all sent' while it asks again, and keeps other words", async () => {
  load.mockResolvedValue(null);
  const stale = mount({ message: say("allCaughtUp") });
  await stale.reconcile();
  expect(stale.screen.message).toBe("");
  expect(stale.props.lastTripSyncRef.current).toBeNull();
  const other = mount({ message: waiting });
  await other.reconcile();
  expect(other.screen.message).toBe(waiting);
  expect(sync).not.toHaveBeenCalled();
});

it("sends nothing when the phone cannot read its copy", async () => {
  load.mockRejectedValue(new Error("unreadable"));
  await mount().reconcile();
  expect(sync).not.toHaveBeenCalled();
});

it("never sends another shop's copy", async () => {
  load.mockResolvedValue(envelope("trip-1", "Reef", { shopSlug: "reef-raiders" }));
  const { props, screen, reconcile } = mount({ message: waiting });
  await reconcile();
  expect(sync).not.toHaveBeenCalled();
  expect(props.verifyAgain).not.toHaveBeenCalled();
  expect(screen.message).toBe(waiting);
});

it("clears another shop's lost notes, and checks the sign-in that owned the copy", async () => {
  const lost = anOfflineRollCallEvent({ noteDisposition: "discarded_erasure_cutoff" });
  load.mockResolvedValue(envelope("trip-1", "Reef", { shopSlug: "reef-raiders", events: [lost] }));
  const { props, screen, reconcile } = mount({ message: waiting });
  props.verifiedTenantSlugRef.current = "reef-raiders";
  await reconcile();
  expect(screen.message).toBe("");
  expect(props.verifyAgain).toHaveBeenCalledTimes(1);
});

it("changes nothing when there was nothing to send", async () => {
  sync.mockResolvedValue(null);
  const { props, reconcile } = mount();
  await reconcile();
  expect(props.onRoundLanded).not.toHaveBeenCalled();
  expect(props.dispatchSaved).not.toHaveBeenCalled();
});

it("never paints an answer that lands after the shop changed", async () => {
  const { props, screen, reconcile } = mount();
  sync.mockImplementation(async () => {
    props.tenantSlugRef.current = "reef-raiders";
    return sent;
  });
  await reconcile();
  expect(props.dispatchSaved).not.toHaveBeenCalled();
  expect(props.lastTripSyncRef.current).toBeNull();
  expect(screen.message).toBe("");
});

it("reads the phone again when a mark was made during the send", async () => {
  const { props, reconcile } = mount();
  sync.mockImplementation(async () => {
    props.selectedTripStorageRef.current.changeRevision += 1;
    return sent;
  });
  await reconcile();
  expect(props.selectedTripStorageRef.current.reload).toHaveBeenCalledTimes(1);
  expect(props.dispatchSaved).not.toHaveBeenCalled();
});

it("does not say all is sent while another shop's marks wait, or before the phone was read", async () => {
  const foreign = envelope("trip-9", "Cave", {
    shopSlug: "reef-raiders",
    events: [anOfflineRollCallEvent()],
  });
  const beside = mount({ list: [foreign] });
  await beside.reconcile();
  expect(beside.screen.message).toBe("");
  const unread = mount({ inventoryReady: false });
  await unread.reconcile();
  expect(unread.screen.message).toBe("");
});

it("hands a changed shop over and says nothing of its own", async () => {
  refuses("shop_changed");
  const { props, screen, reconcile } = mount();
  await reconcile();
  expect(props.handleTenantChanged).toHaveBeenCalledTimes(1);
  expect(screen.message).toBe("");
});

it("says what still waits when a newer check of the shop overtook it twice", async () => {
  refuses("round_superseded");
  const { props, screen, reconcile } = mount({ superseded: "waiting" });
  await reconcile();
  expect(props.onRoundSuperseded).toHaveBeenCalledWith(SHOP, 4);
  expect(screen.message).toBe(waiting);
  expect(props.resolveTenant).toHaveBeenCalledTimes(1);
  expect(props.handleTenantChanged).not.toHaveBeenCalled();
});

it("asks which shop is signed in again when a newer check overtook it once", async () => {
  refuses("round_superseded");
  const { props, screen, reconcile } = mount();
  await reconcile();
  expect(props.resolveTenant).toHaveBeenCalledTimes(2);
  expect(screen.message).toBe("");
});

it("notes a sign-out and promises no retry", async () => {
  refuses("sign_in_required");
  const { props, screen, reconcile } = mount({ message: waiting });
  await reconcile();
  expect(props.noteSignedOut).toHaveBeenCalledWith(true);
  expect(screen.message).toBe("");
});

it.each([
  ["sync_paused", "syncPaused"],
  ["sync_unreachable", "reachError"],
] as const)("says why a send failed: %s", async (code, words) => {
  refuses(code);
  const { props, screen, reconcile } = mount();
  await reconcile();
  expect(screen.message).toBe(say(words));
  expect(props.handleTenantChanged).not.toHaveBeenCalled();
  expect(props.noteSignedOut).not.toHaveBeenCalled();
});

it("keeps a failure to itself once the shop changed", async () => {
  const { props, screen, reconcile } = mount({ message: waiting });
  sync.mockImplementation(async () => {
    props.tenantSlugRef.current = "reef-raiders";
    throw new OfflineManifestError("sync_unreachable");
  });
  await reconcile();
  expect(screen.message).toBe(waiting);
});
