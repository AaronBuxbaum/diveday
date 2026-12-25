// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { syncOfflineManifest } from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import { requestBackgroundFlush } from "@/lib/boarding/background-flush";
import { fetchOfflineManifestIdentity } from "@/lib/boarding/offline-manifest-identity";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { router } from "@/test/client-navigation";
import { anOfflineManifestEnvelope, anOfflineRollCallEvent } from "@/test/offline-manifest";
import { useSendTurns } from "./send-turn";
import { queueCounts, type SyncCard } from "./sync-card";

vi.mock("@/lib/boarding/background-flush", () => ({ requestBackgroundFlush: vi.fn() }));
vi.mock("@/features/boarding/offline", () => ({
  beginOfflineTenantVerificationRound: async () => 7,
  syncOfflineManifest: vi.fn(),
}));
vi.mock("@/lib/boarding/offline-manifest-identity", () => ({
  fetchOfflineManifestIdentity: vi.fn(),
}));

const t = staffTranslator("en-US");
const words = "trips.offlineManifestManager";
const base = anOfflineManifestEnvelope();
const shopSlug = base.snapshot.shop.slug;
type Status = "pending" | "applied" | "rejected";

function holding(
  statuses: Status[],
  noteDisposition?: "discarded_erasure_cutoff" | "discarded_unverified_snapshot",
): OfflineManifestEnvelope {
  return {
    ...base,
    events: statuses.map((syncStatus, index) =>
      anOfflineRollCallEvent({
        clientEventId: `mark-${index}`,
        bookingId: `booking-${index}`,
        syncStatus,
        ...(noteDisposition ? { noteDisposition } : {}),
      }),
    ),
  };
}

function cardAfter(before: OfflineManifestEnvelope, setSaved = vi.fn(() => true)) {
  const revision = Symbol("saved");
  const card = {
    tripId: "trip-1",
    t,
    router,
    payload: { current: base.snapshot },
    savedRevision: { current: revision },
    setSaved,
    counters: { current: queueCounts(before) },
    setMessage: vi.fn(),
    setBusy: vi.fn(),
  } satisfies SyncCard;
  return { card, revision };
}

const sender = (card: SyncCard) => renderHook(() => useSendTurns(card)).result.current;
const signedInTo = (identity: Awaited<ReturnType<typeof fetchOfflineManifestIdentity>>) =>
  vi.mocked(fetchOfflineManifestIdentity).mockResolvedValue(identity);

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  signedInTo({ shopSlug });
});
afterEach(cleanup);

it.each([
  ["one still waiting", ["applied", "pending"], t(`${words}.reconcilePendingOne`, { count: 1 })],
  ["two still waiting", ["pending", "pending"], t(`${words}.reconcilePendingOther`, { count: 2 })],
  ["everything sent", ["applied", "applied"], t(`${words}.reconcileCaughtUp`)],
  ["one refused", ["applied", "rejected"], ""],
] satisfies [string, Status[], string][])(
  "reports %s and re-reads the page",
  async (_, left, said) => {
    const envelope = holding(left);
    vi.mocked(syncOfflineManifest).mockResolvedValue(envelope);
    const { card, revision } = cardAfter(holding(["pending", "applied"]));
    await sender(card)();
    expect(syncOfflineManifest).toHaveBeenCalledExactlyOnceWith("trip-1", shopSlug, 7);
    expect(card.setSaved).toHaveBeenCalledExactlyOnceWith(envelope, revision);
    expect(card.counters.current).toEqual(queueCounts(envelope));
    expect(card.setMessage).toHaveBeenCalledExactlyOnceWith(said);
    expect(router.refresh).toHaveBeenCalledOnce();
  },
);

it("says nothing when nothing changed, even with an old refusal and old removed notes here", async () => {
  for (const same of [
    holding(["rejected"]),
    holding(["applied"], "discarded_erasure_cutoff"),
    holding(["applied"], "discarded_unverified_snapshot"),
  ]) {
    vi.mocked(syncOfflineManifest).mockResolvedValue(same);
    const { card } = cardAfter(same);
    await sender(card)();
    expect(card.setMessage).not.toHaveBeenCalled();
  }
  expect(router.refresh).not.toHaveBeenCalled();
});

it.each([
  ["a new refusal", holding(["rejected"])],
  ["a note removed by an erasure", holding(["applied"], "discarded_erasure_cutoff")],
  ["a note removed unverified", holding(["applied"], "discarded_unverified_snapshot")],
])("re-reads the page for %s with nothing waiting before", async (_, after) => {
  vi.mocked(syncOfflineManifest).mockResolvedValue(after);
  const { card } = cardAfter(holding([]));
  await sender(card)();
  expect(router.refresh).toHaveBeenCalledOnce();
});

it("leaves the page alone when no copy came back, or another write overtook it", async () => {
  const before = holding(["pending"]);
  vi.mocked(syncOfflineManifest).mockResolvedValue(null);
  const gone = cardAfter(before).card;
  await sender(gone)();
  expect(gone.setSaved).not.toHaveBeenCalled();
  expect(gone.setMessage).not.toHaveBeenCalled();

  vi.mocked(syncOfflineManifest).mockResolvedValue(holding(["applied"]));
  const overtaken = cardAfter(
    before,
    vi.fn(() => false),
  ).card;
  await sender(overtaken)();
  expect(overtaken.counters.current).toEqual(queueCounts(before));
  expect(router.refresh).not.toHaveBeenCalled();
});

it("sends no mark while signed out or signed in to another shop", async () => {
  for (const [identity, said] of [
    [{ signedOut: true, words: null }, t(`${words}.reconcileSignIn`)],
    [{ shopSlug: "another-shop" }, t(`${words}.reconcileErrorFallback`)],
    [null, t(`${words}.reconcileErrorFallback`)],
  ] as const) {
    signedInTo(identity);
    const { card } = cardAfter(holding(["pending"]));
    await sender(card)();
    expect(card.setMessage).toHaveBeenCalledExactlyOnceWith(said);
  }
  expect(syncOfflineManifest).not.toHaveBeenCalled();
});

it("hands the queue to the worker with no signal, and after a failed send", async () => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
  const offline = cardAfter(holding(["pending"])).card;
  await sender(offline)();
  expect(requestBackgroundFlush).toHaveBeenCalledOnce();
  expect(syncOfflineManifest).not.toHaveBeenCalled();

  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  vi.mocked(syncOfflineManifest).mockRejectedValue(new Error("dropped"));
  const failed = cardAfter(holding(["pending"])).card;
  await sender(failed)();
  expect(requestBackgroundFlush).toHaveBeenCalledTimes(2);
  expect(failed.setMessage).toHaveBeenCalledExactlyOnceWith(t(`${words}.reconcileErrorFallback`));
});

it("turns a burst into one more pass, and can send again afterwards", async () => {
  const first = Promise.withResolvers<OfflineManifestEnvelope>();
  vi.mocked(syncOfflineManifest)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(holding(["applied"]));
  const send = sender(cardAfter(holding(["pending"])).card);
  const settled = vi.fn();
  const turn = send();
  const burst = [send(), send()].map((joined) => joined.then(settled));
  await vi.waitFor(() => expect(syncOfflineManifest).toHaveBeenCalledOnce());
  expect(settled).not.toHaveBeenCalled();
  first.resolve(holding(["pending"]));
  await Promise.all([turn, ...burst]);
  expect(syncOfflineManifest).toHaveBeenCalledTimes(2);
  await send();
  expect(syncOfflineManifest).toHaveBeenCalledTimes(3);
});
