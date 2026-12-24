// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardSummaryClass, PANEL_INNER_RADIUS } from "@/components/ui/card";
import {
  loadOfflineManifest,
  primeOfflineManifestShell,
  saveOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { identityResponse } from "@/features/boarding/offline-manifest/view-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import type {
  OfflineManifestEnvelope,
  OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { mapNonEmpty } from "@/lib/platform/non-empty-list";
import { nowMs } from "@/lib/time/clock";
import { loadLiveDeckWords } from "@/test/live-deck-words";
import {
  MANIFEST_TRIP_FACTS,
  SOLD_AS_DIVER,
} from "@/test/substrate-fixtures/lib/manifest-test-fixtures";
import { OfflineManifestManager, type OfflineManifestManagerCopy } from "./OfflineManifestManager";
import "@/test/client-navigation";
import { instance } from "@/test/narrow";

const copy: OfflineManifestManagerCopy = {
  checkingDevice: "Checking this device…",
  reconcileRejectedOne: "1 change needs a look.",
  reconcileRejectedOther: "{count} changes need a look.",
  reconcilePendingOne: "1 change waiting to send.",
  reconcilePendingOther: "{count} changes waiting to send.",
  reconcileCaughtUp: "Everything’s sent.",
  reconcileNoteRemoved:
    "Notes typed offline were taken off these marks. The marks stay. Check them on the live list.",
  reconcileNoteEntry: "{subject} · {checkpoint} · {result}",
  reconcileNoteDiverReference: "Diver record {reference}",
  reconcileNoteCrewReference: "Crew record {reference}",
  reconcileNoteChecklistReference: "Checklist item {reference}",
  reconcileNoteMarkKept: "mark kept",
  reconcileNoteMarkNeedsReview: "mark needs review",
  reconcileCheckpointDeparture: "Before departure",
  reconcileCheckpointAfterDive: "After dive {n}",
  reconcileChecklistLocation: "Pre-departure checklist",
  reconcileErrorFallback:
    "Couldn’t reach DiveDay. Your changes are saved on this phone. Open DiveDay when you have signal to send them.",
  reconcileSignIn: "You’re signed out. Sign in again to send the roll call saved on this phone.",
  reconcilePaused:
    "Sending is paused. Keep this phone, and call the roll on paper until the shop says it’s fixed.",
  savingMessage: "Saving the latest manifest to this device…",
  saveErrorFallback:
    "This device couldn’t save the manifest. It’ll try again once you have signal.",
  offlineWithSavedCopy: "Offline. Showing the last saved copy.",
  offlineNoSavedCopy: "No offline copy on this device yet.",
  refreshNoSignal: "No signal. Showing the last saved copy.",
  heading: "Offline safety copy",
  body: "This device keeps an offline copy of the manifest up to date automatically while you have signal. Roll call keeps working offline, and every change is double-checked against the live manifest once you’re back.",
  connectivityOfflineWithCopy: "No signal · device copy",
  connectivityOffline: "No signal",
  connectivityOnline: "Online",
  connectivityOnlineTitle: "This device is online.",
  connectivityOfflineTitle: "This device has no connection right now.",
  freshnessCurrent: "Recently saved copy",
  freshnessAging: "Aging copy",
  freshnessStale: "Stale copy",
  freshnessExpired: "Expired copy",
  pendingSummaryOne: "1 offline change pending",
  pendingSummaryOther: "{count} offline changes pending",
  savedSummary: "Saved {date} · {pending} waiting to send · {rejected} need a look",
  refreshingLabel: "Refreshing…",
  refreshNowLabel: "Refresh now",
  groupHeading: "On this phone",
  openOfflineRollCall: "Open offline roll call",
};

// A stable object, not a fresh one per call — real Next.js useRouter()
// returns the same router reference across renders; a fresh object per call
// would make every callback depending on `router` change identity on every
// render, spuriously re-running effects that depend on it (like the mount
// effect below, which lists `reconcile` — and transitively `router` — as a
// dependency).
vi.mock("@/features/boarding/offline", () => ({
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  loadOfflineManifest: vi.fn(),
  primeOfflineManifestShell: vi.fn(),
  saveOfflineManifest: vi.fn(),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
  syncOfflineManifest: vi.fn(),
}));

const TRIP_ID = "11111111-1111-1111-1111-111111111111";

const payload: OfflineManifestPayload = {
  shop: {
    slug: "blue-mantis",
    name: "Blue Mantis Divers",
    timezone: "America/New_York",
    emergencyReference: { lines: [], vessel: "", shoreContact: "", plan: "" },
  },
  manifests: [
    {
      trip: {
        ...MANIFEST_TRIP_FACTS,
        id: TRIP_ID,
        title: "Two-Tank Reef — Molasses & French",
        startsAt: "2026-08-01T13:00:00.000Z",
        endsAt: "2026-08-01T16:30:00.000Z",
        plannedDives: 2,
      },
      checkpoint: "departure",
      crew: [
        {
          id: "33333333-3333-3333-3333-333333333333",
          fullName: "Sal Moretti",
          roles: ["captain"],
        },
      ],
      divers: [
        {
          ...SOLD_AS_DIVER,
          bookingId: "22222222-2222-2222-2222-222222222222",
          fullName: "Nora Quinn",
          email: null,
          emergencyContactName: "Sam Quinn",
          emergencyContactPhone: "+1-305-555-0100",
          readiness: { status: "ready", blockers: [] },
          rentalFit: { state: "not_recorded" as const },
          nitroxRequested: false,
          rollCall: undefined,
        },
      ],
      summary: {
        totalDivers: 1,
        ready: 1,
        blocked: 0,
        boarded: 0,
        notBoarded: 0,
        notBackAboard: 0,
        awaiting: 1,
        unaccountedFor: 1,
        overCapacity: 0,
        overBoatCapacity: 0,
        notHere: 0,
      },
    },
  ],
};

function envelope(
  events: OfflineManifestEnvelope["events"] = [],
  checklistEvents: OfflineManifestEnvelope["checklistEvents"] = [],
): OfflineManifestEnvelope {
  return {
    snapshot: {
      ...payload,
      version: 5,
      snapshotId: "snapshot-1",
      savedAt: new Date(nowMs()).toISOString(),
      expiresAt: new Date(nowMs() + 1_000_000).toISOString(),
    },
    events,
    checklistEvents,
    arrivalEvents: [],
  };
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setOnline(true);
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => identityResponse("blue-mantis")),
  );
});

describe("OfflineManifestManager", () => {
  it("shows all three pending queues in the closed device summary", async () => {
    setOnline(false);
    const queued = envelope();
    queued.events = [
      {
        clientEventId: "rollcall-1",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: TRIP_ID,
        crewPersonId: "crew-1",
        checkpoint: "departure",
        status: "boarded",
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "pending",
      },
    ];
    queued.checklistEvents = [
      {
        clientEventId: "checklist-1",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: TRIP_ID,
        checklistItemId: "check-1",
        status: "checked",
        note: null,
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "pending",
      },
    ];
    queued.arrivalEvents = [
      {
        clientEventId: "arrival-1",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: TRIP_ID,
        bookingId: "booking-1",
        status: "arrived",
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "pending",
      },
    ];
    vi.mocked(loadOfflineManifest).mockResolvedValue(queued);
    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);
    const summary = screen.getByText(copy.groupHeading).closest("summary");
    if (!summary) throw new Error("missing device summary");
    await waitFor(() =>
      expect(within(summary).getByText("3 offline changes pending")).toBeVisible(),
    );
    vi.mocked(syncOfflineManifest).mockRejectedValue(new Error("network outcome unknown"));
    setOnline(true);
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalled());
    expect(within(summary).getByText("3 offline changes pending")).toBeVisible();
  });

  it("offers offline review for rejected checklist and arrival changes", async () => {
    setOnline(false);
    const rejected = envelope();
    rejected.checklistEvents = [
      {
        clientEventId: "checklist-1",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: TRIP_ID,
        checklistItemId: "check-1",
        status: "checked",
        note: null,
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "rejected",
      },
    ];
    rejected.arrivalEvents = [
      {
        clientEventId: "arrival-1",
        snapshotId: "snapshot-1",
        snapshotSavedAt: "2026-08-01T09:00:00.000Z",
        tripId: TRIP_ID,
        bookingId: "booking-1",
        status: "arrived",
        occurredAt: "2026-08-01T09:10:00.000Z",
        syncStatus: "rejected",
      },
    ];
    vi.mocked(loadOfflineManifest).mockResolvedValue(rejected);
    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("2 changes need a look");
    expect(within(alert).getByRole("link", { name: copy.openOfflineRollCall })).toHaveAttribute(
      "href",
      `/offline-manifest?trip=${TRIP_ID}`,
    );
  });

  it("coalesces overlapping reconcile triggers into one serialized follow-up instead of firing them concurrently", async () => {
    setOnline(true);
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
    vi.mocked(saveOfflineManifest).mockResolvedValue(envelope());
    // Mount's own save+reconcile settles immediately.
    vi.mocked(syncOfflineManifest).mockResolvedValueOnce(envelope());

    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalledTimes(1));

    // From here on, every call hangs until resolved by hand — standing in
    // for the sync route still processing a backlog of offline events (each
    // one publishing its own push signal back to this same device).
    const first = deferred<OfflineManifestEnvelope>();
    vi.mocked(syncOfflineManifest).mockReturnValueOnce(first.promise);

    // A burst of three rapid reconcile triggers (what a run of "manifest
    // changed" pushes looks like from this component's point of view — the
    // `online` event is the easiest one to fire directly in a DOM test, but
    // it funnels through the exact same `refresh` -> `reconcile` path an SSE
    // message would).
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));

    // Only one new call should have started; the other two triggers must
    // coalesce into a single queued follow-up, not each open their own
    // concurrent sync request against the same still-pending batch.
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalledTimes(2));

    const second = deferred<OfflineManifestEnvelope>();
    vi.mocked(syncOfflineManifest).mockReturnValueOnce(second.promise);
    first.resolve(envelope());

    // The queued follow-up now runs — exactly one more call, not two.
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalledTimes(3));

    second.resolve(envelope());
    await Promise.resolve();
    await Promise.resolve();
    expect(syncOfflineManifest).toHaveBeenCalledTimes(3);
  });

  // A rejected event is a tap somebody made on a deck that never entered the
  // safety trail. It used to be one more sentence inside the offline card at
  // the very foot of the page, which is the least likely place on this page
  // for anyone to read it (dive-domain review, DD4).
  it("raises a rejected roll-call event as an alert over the page, not a line in the card", async () => {
    setOnline(true);
    const withRejection = envelope([
      {
        clientEventId: "event-1",
        snapshotId: "snapshot-1",
        snapshotSavedAt: new Date(nowMs()).toISOString(),
        tripId: TRIP_ID,
        bookingId: "22222222-2222-2222-2222-222222222222",
        checkpoint: "departure",
        status: "boarded",
        occurredAt: new Date(nowMs()).toISOString(),
        syncStatus: "rejected",
      },
    ]);
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
    vi.mocked(saveOfflineManifest).mockResolvedValue(withRejection);
    vi.mocked(syncOfflineManifest).mockResolvedValue(withRejection);

    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(copy.reconcileRejectedOne);
    // Pinned over the page rather than sitting inside the card it came from.
    expect(alert.closest("section")).toBeNull();
  });

  it("reports every discarded note by stable subject reference without showing its text", async () => {
    setOnline(true);
    const withDiscardedNote = envelope(
      [
        {
          clientEventId: "event-diver",
          snapshotId: "snapshot-1",
          snapshotSavedAt: new Date(nowMs()).toISOString(),
          tripId: TRIP_ID,
          bookingId: "22222222-2222-2222-2222-222222222222",
          checkpoint: "after_dive_1",
          status: "not_boarded",
          note: "ERASED NOTE TEXT MUST NOT APPEAR",
          occurredAt: new Date(nowMs()).toISOString(),
          syncStatus: "applied",
          noteDisposition: "discarded_erasure_cutoff",
        },
        {
          clientEventId: "event-crew",
          snapshotId: "snapshot-1",
          snapshotSavedAt: new Date(nowMs()).toISOString(),
          tripId: TRIP_ID,
          crewPersonId: "33333333-3333-3333-3333-333333333333",
          checkpoint: "after_dive_2",
          status: "boarded",
          note: null,
          occurredAt: new Date(nowMs()).toISOString(),
          syncStatus: "applied",
          noteDisposition: "discarded_unverified_snapshot",
        },
      ],
      [
        {
          clientEventId: "event-checklist",
          snapshotId: "snapshot-1",
          snapshotSavedAt: new Date(nowMs()).toISOString(),
          tripId: TRIP_ID,
          checklistItemId: "55555555-5555-4555-8555-555555555555",
          status: "checked",
          note: "ERASED CHECKLIST NOTE MUST NOT APPEAR",
          occurredAt: new Date(nowMs()).toISOString(),
          syncStatus: "applied",
          noteDisposition: "discarded_erasure_cutoff",
        },
      ],
    );
    vi.mocked(loadOfflineManifest).mockResolvedValue(withDiscardedNote);
    vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
    vi.mocked(saveOfflineManifest).mockResolvedValue(withDiscardedNote);
    vi.mocked(syncOfflineManifest).mockResolvedValue(withDiscardedNote);

    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);

    expect(
      await screen.findByText("Diver record 22222222 · After dive 1 · mark kept"),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Crew record 33333333 · After dive 2 · mark kept"),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Checklist item 55555555 · Pre-departure checklist · mark kept"),
    ).toBeInTheDocument();
    expect(screen.queryByText("ERASED NOTE TEXT MUST NOT APPEAR")).not.toBeInTheDocument();
    expect(screen.queryByText("ERASED CHECKLIST NOTE MUST NOT APPEAR")).not.toBeInTheDocument();
    expect(screen.getByText(copy.reconcileNoteRemoved).closest("details")).toBeNull();
  });

  it("keeps a checklist-only note loss notice visible outside the collapsed disclosure", async () => {
    setOnline(true);
    const saved = envelope(
      [],
      [
        {
          clientEventId: "event-checklist-only",
          snapshotId: "snapshot-1",
          snapshotSavedAt: new Date(nowMs()).toISOString(),
          tripId: TRIP_ID,
          checklistItemId: "55555555-5555-4555-8555-555555555555",
          status: "checked",
          note: null,
          occurredAt: new Date(nowMs()).toISOString(),
          syncStatus: "applied",
          noteDisposition: "discarded_erasure_cutoff",
        },
      ],
    );
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
    vi.mocked(saveOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValue(saved);

    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);

    const notice = await screen.findByText(copy.reconcileNoteRemoved);
    expect(notice).toBeVisible();
    expect(notice.closest("details")).toBeNull();
    expect(
      screen.getByText("Checklist item 55555555 · Pre-departure checklist · mark kept"),
    ).toBeVisible();
  });

  it("never uses names from a live payload in a discarded-note notice", async () => {
    setOnline(true);
    const anonymizedPayload = {
      ...payload,
      manifests: mapNonEmpty(payload.manifests, (manifest) => ({
        ...manifest,
        divers: manifest.divers.map((diver) => ({ ...diver, fullName: "[anonymized]" })),
      })),
    };
    const event = {
      clientEventId: "event-erased-diver",
      snapshotId: "snapshot-1",
      snapshotSavedAt: new Date(nowMs()).toISOString(),
      tripId: TRIP_ID,
      bookingId: "22222222-2222-2222-2222-222222222222",
      checkpoint: "after_dive_1" as const,
      status: "not_boarded" as const,
      note: null,
      occurredAt: new Date(nowMs()).toISOString(),
      syncStatus: "applied" as const,
      noteDisposition: "discarded_erasure_cutoff" as const,
    };
    const saved = envelope([event]);
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
    vi.mocked(saveOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValue(saved);

    render(<OfflineManifestManager payload={anonymizedPayload} locale="en-US" copy={copy} />);

    expect(
      await screen.findByText("Diver record 22222222 · After dive 1 · mark kept"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nora Quinn · After dive 1 · mark kept")).not.toBeInTheDocument();
  });

  // The "Saved …" timestamp used to call the bare `toLocaleString()`
  // (the JS runtime's default locale, no shop timezone) — the one date on
  // this whole surface that ignored both the negotiated staff locale and
  // AGENTS.md's "never hard-code a locale" rule. It must render through the
  // same `formatDateTimeTz` + shop timezone every other staff date uses.
  it("formats the saved timestamp for the negotiated locale and shop timezone, not the runtime default", async () => {
    setOnline(true);
    const saved = envelope();
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
    vi.mocked(saveOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValueOnce(saved);

    render(<OfflineManifestManager payload={payload} locale="es-ES" copy={copy} />);
    await waitFor(() => expect(syncOfflineManifest).toHaveBeenCalledTimes(1));

    const expected = new Intl.DateTimeFormat("es-ES", {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      timeZone: "America/New_York",
    }).format(new Date(saved.snapshot.savedAt));

    expect(
      await screen.findByText(new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))),
    ).toBeInTheDocument();
  });

  it("keeps status visible while grouping full-size offline actions inside the disclosure", async () => {
    setOnline(false);
    const saved = envelope();
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);

    render(
      <OfflineManifestManager payload={payload} locale="en-US" copy={copy}>
        <div data-testid="device-settings">Device settings</div>
      </OfflineManifestManager>,
    );

    const heading = await screen.findByRole("heading", { name: "On this phone" });
    const disclosure = heading.closest("details");
    expect(disclosure).not.toBeNull();
    expect(instance(disclosure, HTMLDetailsElement).open).toBe(false);
    expect(screen.getByText("No signal · device copy")).toBeVisible();

    const group = within(instance(disclosure, HTMLElement));
    expect(group.getByRole("button", { name: "Refresh now" }).className).toContain("min-h-14");
    expect(group.getByRole("link", { name: "Open offline roll call" }).className).toContain(
      "min-h-14",
    );
    expect(group.getByTestId("device-settings")).toBeInTheDocument();
  });

  /**
   * The summary sits flush inside a panel that does not clip, so its hover fill
   * draws its own corners. At `rounded-lg` (12px) against the panel's 20px it
   * poked out past the panel's curve at every corner it touched — the probe's
   * `fill-corners` flag on 13 manifest captures. It takes the panel's inner
   * corner (20 less the 1px border) wherever it touches the panel: all four
   * while closed, when the summary is the whole card; the top two once open,
   * when its bottom edge meets the body and a curve there would float the band
   * off the rows beneath it. It is the card face every card disclosure wears
   * (`cardSummaryClass`), so the manifest's three cards fill, ring and space
   * their carets one way.
   */
  it("gives the summary's hover fill the panel's inner corner where it touches the panel", async () => {
    setOnline(false);
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope());

    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);

    const heading = await screen.findByRole("heading", { name: "On this phone" });
    const summary = heading.closest("summary");
    expect(summary).toHaveClass(PANEL_INNER_RADIUS, "[[open]>&]:rounded-b-none");
    for (const token of cardSummaryClass().split(" ")) expect(summary).toHaveClass(token);
    expect(summary).not.toHaveClass("rounded-lg");
  });

  /**
   * The freshness pill arrives when the mount's save lands, which is whenever
   * the service worker answers. The visual suite shot `manifest-running-late`
   * with "Online" alone on one run and "Online · Fresh copy" on the next,
   * so the card says when that first save has settled, and the
   * capture waits for it.
   */
  it("says the device copy is pending until the mount's save settles, then settled", async () => {
    setOnline(true);
    const save = deferred<OfflineManifestEnvelope>();
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    vi.mocked(primeOfflineManifestShell).mockResolvedValue(undefined);
    vi.mocked(saveOfflineManifest).mockReturnValue(save.promise);
    vi.mocked(syncOfflineManifest).mockResolvedValue(envelope());

    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);
    const card = (await screen.findByRole("heading", { name: "On this phone" })).closest(
      "[data-offline-copy]",
    );
    expect(card).toHaveAttribute("data-offline-copy", "pending");
    expect(screen.queryByText("Recently saved copy")).toBeNull();

    save.resolve(envelope());
    await waitFor(() => expect(card).toHaveAttribute("data-offline-copy", "settled"));
    expect(screen.getByText("Recently saved copy")).toBeVisible();
  });

  it("settles at once when there is no signal to save over", async () => {
    setOnline(false);
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope());
    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);
    const card = (await screen.findByRole("heading", { name: "On this phone" })).closest(
      "[data-offline-copy]",
    );
    await waitFor(() => expect(card).toHaveAttribute("data-offline-copy", "settled"));
  });

  it("labels an expired copy retained for pending work as expired", async () => {
    setOnline(false);
    const saved = envelope();
    saved.snapshot.expiresAt = new Date(nowMs() - 1).toISOString();
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);
    expect(await screen.findByText("Expired copy")).toBeVisible();
    expect(screen.queryByText("Recently saved copy")).toBeNull();
  });

  it.each([
    ["holds every alert's words", { release: "r1", text: "asthma", textRelease: "r1" }, true],
    ["still lacks a re-signed alert", { release: "r2", text: "asthma", textRelease: "r1" }, false],
  ])(
    "says the medical alerts are on this phone only when the copy %s",
    async (_case, medicalAlert, shown) => {
      setOnline(false);
      const saved = envelope();
      saved.medicalAlertsSavedBy = {
        personId: "44444444-4444-4444-4444-444444444444",
        name: "Sal",
        savedAt: "2026-08-01T08:00:00.000Z",
      };
      saved.snapshot.manifests = mapNonEmpty(saved.snapshot.manifests, (manifest) => ({
        ...manifest,
        divers: manifest.divers.map((diver) => ({ ...diver, medicalAlert })),
      }));
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      await loadLiveDeckWords();
      render(<OfflineManifestManager payload={payload} locale="en-US" copy={copy} />);
      expect(await screen.findByText("Recently saved copy")).toBeInTheDocument();
      const line = screen.queryByText(
        staffTranslator("en-US")("manifest.medicalAlertsOnThisPhone"),
      );
      if (shown) expect(line).toBeInTheDocument();
      else expect(line).toBeNull();
    },
  );
});
