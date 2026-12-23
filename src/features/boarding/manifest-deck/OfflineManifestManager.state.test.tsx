// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offlineManifestManagerCopy } from "@/app/shop/[shopSlug]/trips/[id]/manifest/_components/manifest-copy";
import { savedCopy } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import type {
  OfflineChecklistEvent,
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { DeckFlow } from "./DeckFlow";
import { OfflineManifestManager } from "./OfflineManifestManager";
import type { useOfflineManifestSync } from "./use-offline-manifest-sync";

type SyncState = ReturnType<typeof useOfflineManifestSync>;
const sync = vi.hoisted((): { state: SyncState | null } => ({ state: null }));
vi.mock("./use-offline-manifest-sync", () => ({ useOfflineManifestSync: () => sync.state }));

const NOW = Date.parse("2026-08-01T12:30:00.000Z");
const clock = vi.hoisted(() => ({ now: 0 }));
vi.mock("@/lib/time/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/time/clock")>()),
  nowDate: () => new Date(clock.now),
  nowMs: () => clock.now,
}));

const t = staffTranslator("en-US");
const copy = offlineManifestManagerCopy(t);
const MINUTE = 60_000;

beforeEach(() => {
  clock.now = NOW;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function saved(change: (copy: OfflineManifestEnvelope) => void = () => {}) {
  const copied = savedCopy();
  copied.snapshot.savedAt = new Date(NOW - MINUTE).toISOString();
  copied.snapshot.expiresAt = new Date(NOW + 24 * 60 * MINUTE).toISOString();
  change(copied);
  return copied;
}

function rollCallEvent(
  syncStatus: OfflineRollCallEvent["syncStatus"],
  extra: Partial<OfflineRollCallEvent> = {},
): OfflineRollCallEvent {
  return {
    clientEventId: `event-${Math.random()}`,
    snapshotId: "snap-trip-1",
    snapshotSavedAt: new Date(NOW - MINUTE).toISOString(),
    bookingId: "b-priya-0000aaaa",
    tripId: "trip-1",
    checkpoint: "departure",
    status: "boarded",
    occurredAt: new Date(NOW).toISOString(),
    syncStatus,
    ...extra,
  };
}

function state(envelope: OfflineManifestEnvelope | null, extra: Partial<SyncState> = {}) {
  const next: SyncState = {
    tripId: "trip-1",
    saved: envelope,
    message: "",
    busy: false,
    settled: true,
    refresh: vi.fn(),
    ...extra,
  };
  sync.state = next;
  return next;
}

function manager() {
  return <OfflineManifestManager payload={savedCopy().snapshot} locale="en-US" copy={copy} />;
}

function inDeck(details: ReactNode) {
  return (
    <DeckFlow
      people={[]}
      t={t}
      checkpoint="Departure"
      progress="0 of 0"
      complete={false}
      locale="en-US"
      timeZone="America/New_York"
      details={details}
    />
  );
}

const deviceNotice = () => document.querySelector("[data-deck-device-status]");

describe("the device card's chips", () => {
  it.each([
    ["a fresh copy", MINUTE, copy.freshnessCurrent],
    ["an aging copy", 60 * MINUTE, copy.freshnessAging],
    ["a stale copy", 5 * 60 * MINUTE, copy.freshnessStale],
  ])("labels %s", (_, age, label) => {
    state(saved((c) => (c.snapshot.savedAt = new Date(NOW - age).toISOString())));
    render(manager());
    expect(screen.getByText(label)).toBeVisible();
  });

  it("labels a copy expired at the very moment it expires, however recently it was saved", () => {
    state(saved((c) => (c.snapshot.expiresAt = new Date(NOW).toISOString())));
    render(manager());
    expect(screen.getByText(copy.freshnessExpired)).toBeVisible();
    expect(screen.getByText(copy.freshnessExpired)).toHaveClass("bg-danger-tint");
    expect(screen.queryByText(copy.freshnessCurrent)).toBeNull();
  });

  it("labels a copy expired when its expiry cannot be read", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state(saved((c) => (c.snapshot.expiresAt = "not a time")));
    render(manager());
    expect(screen.getByText(copy.freshnessExpired)).toBeVisible();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("says nothing of freshness, pending or review with no copy on the device", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state(null);
    render(manager());
    expect(vi.getTimerCount()).toBe(0);
    for (const label of [
      copy.freshnessCurrent,
      copy.freshnessAging,
      copy.freshnessStale,
      copy.freshnessExpired,
    ])
      expect(screen.queryByText(label)).toBeNull();
    expect(screen.queryByText(/pending/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("link", { name: copy.openOfflineRollCall })).toBeNull();
  });

  it("counts a single mark waiting to send", () => {
    state(saved((c) => c.events.push(rollCallEvent("pending"))));
    render(manager());
    expect(screen.getByText(copy.pendingSummaryOne.replace("{count}", "1"))).toBeVisible();
  });

  it("counts what waits to send, and nothing when nothing does", () => {
    state(saved((c) => c.events.push(rollCallEvent("pending"), rollCallEvent("pending"))));
    const { unmount } = render(manager());
    expect(screen.getByText(copy.pendingSummaryOther.replace("{count}", "2"))).toBeVisible();
    unmount();
    state(saved((c) => c.events.push(rollCallEvent("applied"))));
    render(manager());
    expect(screen.queryByText(/pending/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the saved copy on the no-signal chip only when there is one", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    state(saved());
    const { unmount } = render(manager());
    expect(screen.getByText(copy.connectivityOfflineWithCopy)).toBeVisible();
    unmount();
    state(null);
    render(manager());
    expect(screen.getByText(copy.connectivityOffline)).toBeVisible();
  });
});

describe("a copy that expires while the card is open", () => {
  it("relabels itself expired the moment its expiry passes", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state(saved((c) => (c.snapshot.expiresAt = new Date(NOW + MINUTE).toISOString())));
    render(manager());
    expect(screen.getByText(copy.freshnessCurrent)).toBeVisible();
    clock.now = NOW + MINUTE - 1;
    act(() => {
      vi.advanceTimersByTime(MINUTE - 1);
    });
    expect(screen.getByText(copy.freshnessCurrent)).toBeVisible();
    clock.now = NOW + MINUTE;
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText(copy.freshnessExpired)).toBeVisible();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still waits for an expiry one millisecond out rather than settling early", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state(saved((c) => (c.snapshot.expiresAt = new Date(NOW + 1).toISOString())));
    render(manager());
    expect(screen.getByText(copy.freshnessCurrent)).toBeVisible();
    expect(vi.getTimerCount()).toBe(1);
    clock.now = NOW + 1;
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText(copy.freshnessExpired)).toBeVisible();
  });

  it("never asks a timer to wait longer than a browser can", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const timeout = vi.spyOn(globalThis, "setTimeout");
    state(
      saved((c) => (c.snapshot.expiresAt = new Date(NOW + 40 * 24 * 60 * MINUTE).toISOString())),
    );
    render(manager());
    const delays = timeout.mock.calls.map(([, delay]) => delay ?? 0);
    expect(delays.length).toBeGreaterThan(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(2 ** 31 - 1);
    expect(Math.max(...delays)).toBe(2 ** 31 - 1);
  });

  it("stops its timer when the card closes", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    state(saved((c) => (c.snapshot.expiresAt = new Date(NOW + MINUTE).toISOString())));
    const { unmount } = render(manager());
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("notes taken off marks offline", () => {
  function noteLoss(events: (OfflineRollCallEvent | OfflineChecklistEvent)[]) {
    state(
      saved((c) => {
        for (const event of events)
          if ("checklistItemId" in event) c.checklistEvents.push(event);
          else c.events.push(event);
      }),
    );
    render(manager());
    return screen.getByText(copy.reconcileNoteRemoved).closest("[role=status]");
  }

  it("names each mark's checkpoint and whether it still needs review", () => {
    const notice = noteLoss([
      rollCallEvent("applied", {
        noteDisposition: "discarded_erasure_cutoff",
        checkpoint: "departure",
      }),
      rollCallEvent("rejected", {
        noteDisposition: "discarded_erasure_cutoff",
        checkpoint: "after_dive_2",
        bookingId: undefined,
        crewPersonId: "crew-dana-0000bbbb",
      }),
      rollCallEvent("applied", {
        noteDisposition: "discarded_erasure_cutoff",
        checkpoint: "after_dive_1",
        reviewRequired: true,
      }),
      rollCallEvent("applied", {
        noteDisposition: "discarded_erasure_cutoff",
        checkpoint: "after_dive_3",
        reviewRequired: false,
      }),
    ]);
    const entries = [...(notice?.querySelectorAll("li") ?? [])].map((item) => item.textContent);
    const entry = (subject: string, checkpoint: string, result: string) =>
      copy.reconcileNoteEntry
        .replace("{subject}", subject)
        .replace("{checkpoint}", checkpoint)
        .replace("{result}", result);
    expect(entries).toEqual([
      entry(
        copy.reconcileNoteDiverReference.replace("{reference}", "0000aaaa"),
        copy.reconcileCheckpointDeparture,
        copy.reconcileNoteMarkKept,
      ),
      entry(
        copy.reconcileNoteCrewReference.replace("{reference}", "0000bbbb"),
        copy.reconcileCheckpointAfterDive.replace("{n}", "2"),
        copy.reconcileNoteMarkNeedsReview,
      ),
      entry(
        copy.reconcileNoteDiverReference.replace("{reference}", "0000aaaa"),
        copy.reconcileCheckpointAfterDive.replace("{n}", "1"),
        copy.reconcileNoteMarkNeedsReview,
      ),
      entry(
        copy.reconcileNoteDiverReference.replace("{reference}", "0000aaaa"),
        copy.reconcileCheckpointAfterDive.replace("{n}", "3"),
        copy.reconcileNoteMarkKept,
      ),
    ]);
  });

  it("shows no notice when no note was taken off", () => {
    state(saved((c) => c.events.push(rollCallEvent("applied"))));
    render(manager());
    expect(screen.queryByText(copy.reconcileNoteRemoved)).toBeNull();
  });
});

describe("the card's own controls", () => {
  it("refreshes on request, marked as the crew's own", () => {
    const { refresh } = state(saved());
    render(manager());
    fireEvent.click(screen.getByRole("button", { name: copy.refreshNowLabel }));
    expect(refresh).toHaveBeenCalledWith({ manual: true });
  });

  it("says it is refreshing and takes no second press meanwhile", () => {
    state(saved(), { busy: true });
    render(manager());
    expect(screen.getByRole("button", { name: copy.refreshingLabel })).toBeDisabled();
  });

  it("opens the offline roll call for this trip when a copy is saved", () => {
    state(saved());
    render(manager());
    expect(screen.getByRole("link", { name: copy.openOfflineRollCall })).toHaveAttribute(
      "href",
      "/offline-manifest?trip=trip-1",
    );
  });
});

describe("device problems lifted into the Deck", () => {
  it.each([
    [
      "an aging copy",
      (c: OfflineManifestEnvelope) =>
        (c.snapshot.savedAt = new Date(NOW - 60 * MINUTE).toISOString()),
      copy.freshnessAging,
    ],
    [
      "a stale copy",
      (c: OfflineManifestEnvelope) =>
        (c.snapshot.savedAt = new Date(NOW - 5 * 60 * MINUTE).toISOString()),
      copy.freshnessStale,
    ],
    [
      "an expired copy",
      (c: OfflineManifestEnvelope) => (c.snapshot.expiresAt = new Date(NOW).toISOString()),
      copy.freshnessExpired,
    ],
    [
      "a refused change",
      (c: OfflineManifestEnvelope) => c.events.push(rollCallEvent("rejected")),
      copy.reconcileRejectedOne.replace("{count}", "1"),
    ],
  ])("names %s", async (_, change, words) => {
    state(saved(change));
    render(inDeck(manager()));
    await waitFor(() => expect(deviceNotice()).toHaveTextContent(words));
  });

  it("joins every problem into one line", async () => {
    state(
      saved((c) => {
        c.snapshot.savedAt = new Date(NOW - 60 * MINUTE).toISOString();
        c.events.push(rollCallEvent("pending"));
      }),
      { message: "Sync could not reach DiveDay" },
    );
    render(inDeck(manager()));
    await waitFor(() =>
      expect(deviceNotice()?.textContent).toBe(
        [
          copy.pendingSummaryOne.replace("{count}", "1"),
          copy.freshnessAging,
          "Sync could not reach DiveDay",
        ].join(" · "),
      ),
    );
  });

  it.each([
    ["checking the device", copy.checkingDevice],
    ["saving", copy.savingMessage],
    ["caught up", copy.reconcileCaughtUp],
  ])("stays silent while the card is only %s", async (_, message) => {
    state(saved(), { message });
    render(inDeck(manager()));
    await act(async () => {});
    expect(deviceNotice()).toBeNull();
  });

  it("takes its problem back down when it leaves the Deck", async () => {
    state(saved((c) => c.events.push(rollCallEvent("pending"))));
    const { rerender } = render(inDeck(manager()));
    await waitFor(() => expect(deviceNotice()).not.toBeNull());
    rerender(inDeck(null));
    expect(deviceNotice()).toBeNull();
  });
});
