// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OfflineManifestView } from "@/components/OfflineManifestView";
import { staffTranslator } from "@/i18n/staff-messages";
import {
  appendOfflineRollCall,
  loadOfflineManifest,
  OfflineManifestError,
  syncOfflineManifest,
} from "@/lib/boarding/offline-manifest-store";
import type {
  OfflineManifestEnvelope,
  OfflineManifestPayload,
} from "@/lib/boarding/offline-manifests";
import { withSavedMark } from "@/test/saved-roll-call-evidence";
import {
  borderUtilities,
  FROZEN_MS,
  identityResponse,
  richEnvelope,
  setOnline,
} from "./view-fixtures";

let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  usePathname: () => "/offline-manifest",
  useSearchParams: () => searchParams,
}));
vi.mock("@/lib/boarding/offline-manifest-store", async () => ({
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  // The real class, not a stand-in: the view branches on
  // `error instanceof OfflineManifestError` and then on `error.code`, so a
  // duplicate declared here would make every refusal fall through to the
  // generic message and the copy tests below would assert nothing.
  OfflineManifestError: (
    await vi.importActual<typeof import("@/lib/boarding/offline-manifest-store")>(
      "@/lib/boarding/offline-manifest-store",
    )
  ).OfflineManifestError,
  // The counter's queue is a *different* writer from roll call's, and this
  // mock keeps them apart so a test can prove which one a tap reached
  // (ADR 20260907-the-counter-survives-offline).
  appendOfflineArrival: vi.fn(),
  appendOfflineRollCall: vi.fn(),
  listOfflineManifests: vi.fn().mockResolvedValue([]),
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
  loadOfflineManifest: vi.fn(),
  purgeOfflineManifestsExceptShop: vi.fn().mockResolvedValue([]),
  syncOfflineManifest: vi.fn(),
  // The retention ceiling's discard notice: nothing thrown away is the right
  // default for every test that isn't about one.
  readDiscardedOfflineRecords: vi.fn().mockResolvedValue([]),
  acknowledgeDiscardedOfflineRecords: vi.fn().mockResolvedValue(undefined),
  // The version-mismatch banner (task 124) resolves this on mount; no active
  // worker in jsdom, so "nothing to warn about" is the correct default here.
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
}));

beforeEach(() => {
  searchParams = new URLSearchParams();
  setOnline(true);
  // reconcileList learns "the currently authenticated shop" from this same
  // endpoint before syncing any pending event — default to matching the
  // fixtures' own shop ("blue-mantis") so existing reconcile tests keep
  // working; tests for the cross-shop case override this per-call.
  // A fresh Response per call: a body can be consumed only once, and more than
  // one caller reaches this endpoint per mount.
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

const t = staffTranslator("en-US");

async function selectPerson(name = "Priya Shah") {
  await screen.findByRole("heading", { name: t("manifest.deck.title") });
  fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.find") }));
  fireEvent.click(screen.getByRole("button", { name }));
}

async function openPersonDetails(name = "Priya Shah") {
  await selectPerson(name);
  fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.exception") }));
}

function openDeckDetails() {
  const summary = screen.getByText(t("manifest.deck.details"), { selector: "summary" });
  if (!summary.closest("details")?.open) fireEvent.click(summary);
}

function deliveryRegion() {
  const region = screen
    .getAllByRole("status")
    .find((element) => element.closest("#deck-flow") && !element.closest("details"));
  if (!region) throw new Error("Deck delivery status missing");
  return within(region);
}

function openException() {
  const panel = document.querySelector<HTMLDetailsElement>("details[data-roll-call-exception]");
  if (!panel) throw new Error("selected person's exception panel missing");
  if (!panel.open) fireEvent.click(panel.querySelector("summary") as HTMLElement);
}

// Task 72 — dive-domain-expert review invariants (persona 10 Sal,
// docs/product/archive/ux-personas-20260730-findings.md), exercised at the UI
// level. The pure-function guarantees these depend on are covered directly
// in src/lib/boarding/offline-manifests.test.ts and src/lib/boarding/offline-manifest-store.test.ts;
// these confirm the ported UI honors them rather than adding its own gate.
describe("OfflineManifestView — ported boat affordances (task 72)", () => {
  beforeEach(() => {
    setOnline(false);
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    vi.stubGlobal("vibrate", undefined);
    Object.defineProperty(navigator, "vibrate", {
      value: vi.fn(),
      configurable: true,
      writable: true,
    });
  });

  it("invariant 1: hides Board for a not-ready diver at departure but shows it after a numbered dive", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", { readiness: "blocked" }),
    );
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    // Departure: no Board button for the blocked diver, only Not boarded.
    expect(screen.queryByRole("button", { name: "Mark boarded" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark not boarded" })).toBeInTheDocument();

    // Switch to the after-dive-1 checkpoint — a pure headcount now.
    openDeckDetails();
    fireEvent.click(screen.getByRole("button", { name: "After dive 1" }));
    await openPersonDetails();
    expect(screen.getByRole("button", { name: "Mark boarded" })).toBeVisible();
  });

  // Review of #1840: the circle takes the tap away from a blocked diver at the
  // dock, never the fact. Boarded-and-blocked drew the empty dashed ring
  // beside a "Boarded" pill.
  for (const [status, drawn] of [
    ["boarded", "aboard"],
    ["not_boarded", "ashore"],
  ] as const) {
    it(`draws a blocked diver recorded ${status} at the dock as ${drawn}, with no tap`, async () => {
      searchParams = new URLSearchParams({ trip: "trip-1" });
      vi.mocked(loadOfflineManifest).mockResolvedValue(
        richEnvelope(
          "trip-1",
          { readiness: "blocked" },
          {
            events: [
              {
                clientEventId: `evt-${status}`,
                snapshotId: "snap-trip-1",
                snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
                tripId: "trip-1",
                bookingId: "diver-priya",
                checkpoint: "departure",
                status,
                occurredAt: new Date(FROZEN_MS).toISOString(),
                syncStatus: "pending",
              },
            ],
          },
        ),
      );
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);

      render(<OfflineManifestView />);
      await openPersonDetails();

      const row = document.getElementById("offline-roll-call-diver-priya") as HTMLElement;
      expect(row.querySelector("[data-mark-state]")?.getAttribute("data-mark-state")).toBe(drawn);
      // Aboard over a block is never the calm green: it
      // takes the awaiting slate, and the block is the status line's danger
      // ink (visual review polish, B01); left ashore keeps its own recorded
      // tone.
      if (status === "boarded") {
        expect(row.className).toContain("border-border-strong");
        expect(row.className).not.toContain("bg-success-tint");
        expect(row.querySelector("h3")?.parentElement?.nextElementSibling).toHaveClass(
          "text-danger",
        );
      } else {
        expect(row.className).toContain("border-warning");
      }
      const onTheRow = Array.from(row.querySelectorAll("button")).filter(
        (button) => !button.closest("details"),
      );
      expect(onTheRow).toEqual([]);
    });
  }

  it("invariant 2: recording boarded after a numbered dive for a not-ready diver succeeds as a pure headcount", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
    const saved = richEnvelope("trip-1", { readiness: "blocked" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
    const afterBoard: OfflineManifestEnvelope = {
      ...saved,
      events: [
        {
          clientEventId: "evt-1",
          snapshotId: saved.snapshot.snapshotId,
          snapshotSavedAt: saved.snapshot.savedAt,
          tripId: "trip-1",
          bookingId: "diver-priya",
          checkpoint: "after_dive_1",
          status: "boarded",
          occurredAt: new Date(FROZEN_MS).toISOString(),
          syncStatus: "pending",
        },
      ],
    };
    vi.mocked(appendOfflineRollCall).mockResolvedValue(afterBoard);

    render(<OfflineManifestView />);
    await openPersonDetails();
    const boardButton = screen.getByRole("button", { name: "Mark boarded" });
    fireEvent.click(boardButton);

    await waitFor(() =>
      expect(appendOfflineRollCall).toHaveBeenCalledWith("trip-1", {
        bookingId: "diver-priya",
        checkpoint: "after_dive_1",
        status: "boarded",
        observedEvidenceIds: [],
        meetingDay: undefined,
        note: undefined,
        snapshotId: saved.snapshot.snapshotId,
        snapshotSavedAt: saved.snapshot.savedAt,
        erasureEpochToken: saved.snapshot.erasureEpochToken,
      }),
    );
    // No refusal message — the tap actually recorded, matching what the
    // visible "Board" button implied it would do.
    expect(screen.getByText(t("manifest.deck.pendingReceipt"))).toBeVisible();
    expect(screen.queryByText(/does not allow boarding/)).not.toBeInTheDocument();
  });

  /** A refusal describes saved readiness, rather than claiming it is current. */
  it("says the readiness it refused on was true when the copy was saved", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
    vi.mocked(appendOfflineRollCall).mockRejectedValue(new OfflineManifestError("not_allowed"));

    render(<OfflineManifestView />);
    await openPersonDetails();
    fireEvent.click(screen.getByRole("button", { name: "Mark boarded" }));

    expect(
      await deliveryRegion().findByText(t("shared.offlineManifest.single.record.notAllowed")),
    ).toBeInTheDocument();
  });

  it("invariant 3: an expired copy shows no board/not-board buttons, a distinct message, and never fires a haptic or the celebration", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1" });
    const expired = richEnvelope(
      "trip-1",
      {},
      { expiresAt: new Date(FROZEN_MS - 1000).toISOString() },
    );
    vi.mocked(loadOfflineManifest).mockResolvedValue(expired);
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    expect(screen.queryByRole("button", { name: "Mark boarded" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark not boarded" })).not.toBeInTheDocument();
    // The distinct expired banner and the per-diver "record on the live
    // manifest" copy — not the generic freshness banner every other stale
    // copy shows.
    expect(
      deliveryRegion().getByText(t("shared.offlineManifest.single.expiredBanner")),
    ).toBeInTheDocument();
    expect(screen.getByText("Expired — record on the live manifest")).toBeVisible();
    const disabledRecord = screen.getByRole("button", { name: "Record Priya Shah aboard" });
    expect(disabledRecord).toBeDisabled();
    fireEvent.click(disabledRecord);
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
    expect(navigator.vibrate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("sub-surface-ripple")).not.toBeInTheDocument();
  });

  it("invariant 4 / DOM-H3: recording a diver as not back aboard after a dive neither closes the checkpoint nor celebrates", async () => {
    // Recording the last awaiting diver as missing must never close the checkpoint.
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
    const saved = richEnvelope("trip-1", { withCarriedNotBoarded: true, crewCalled: true });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
    const afterNotBoard: OfflineManifestEnvelope = {
      ...saved,
      events: [
        {
          clientEventId: "evt-1",
          snapshotId: saved.snapshot.snapshotId,
          snapshotSavedAt: saved.snapshot.savedAt,
          tripId: "trip-1",
          bookingId: "diver-priya",
          checkpoint: "after_dive_1",
          status: "not_boarded",
          occurredAt: new Date(FROZEN_MS).toISOString(),
          syncStatus: "pending",
        },
      ],
    };
    vi.mocked(appendOfflineRollCall).mockResolvedValue(afterNotBoard);

    render(<OfflineManifestView />);
    await openPersonDetails();
    // Not complete yet — Priya is still awaiting.
    expect(screen.queryByTestId("sub-surface-ripple")).not.toBeInTheDocument();

    // After a dive the control is worded for what it means here, and never
    // settles into a green-checked "Not boarded ✓" beside a diver in the water.
    expect(screen.queryByRole("button", { name: "Mark not boarded" })).not.toBeInTheDocument();
    const priyaRow = () => {
      const row = document.getElementById("offline-roll-call-diver-priya");
      if (!row) throw new Error("Priya's row missing");
      return within(row);
    };
    openException();
    fireEvent.click(priyaRow().getByRole("button", { name: "Mark not back aboard" }));
    await waitFor(() => expect(appendOfflineRollCall).toHaveBeenCalled());

    // Every diver has a result, but one of them did not come back: the
    // checkpoint stays open, exactly as the live manifest reports it.
    expect(await screen.findByText(t("manifest.deck.savedMissing"))).toBeVisible();
    await openPersonDetails();
    openException();
    expect(priyaRow().getByRole("button", { name: "Not back aboard" })).toBeVisible();
    expect(screen.queryByText(/Not boarded ☑️/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.home") }));
    expect(screen.queryByText(t("manifest.deck.complete"))).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("manifest.deck.attention") })).toBeVisible();
    expect(screen.queryByText(/everyone’s aboard/)).not.toBeInTheDocument();

    // Flush effects before proving that no celebration followed the missing-person statement.
    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByTestId("sub-surface-ripple")).not.toBeInTheDocument();
    // MilestoneHaptics is keyed off the true boarded count too (0 of 2) —
    // no 100%-milestone vibration for a roll call where nobody boarded.
    expect(navigator.vibrate).not.toHaveBeenCalledWith([100, 50, 100, 50, 200]);
  });

  it("invariant 5: pending/rejected sync counts stay visible even once local roll call reads complete", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1" });
    const saved = richEnvelope(
      "trip-1",
      {},
      {
        events: [
          {
            clientEventId: "evt-1",
            snapshotId: "snap-trip-1",
            snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
            tripId: "trip-1",
            bookingId: "diver-priya",
            checkpoint: "departure",
            status: "boarded",
            occurredAt: new Date(FROZEN_MS).toISOString(),
            syncStatus: "pending",
          },
        ],
      },
    );
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValue(saved); // still pending after "reconcile"

    render(<OfflineManifestView />);
    await openPersonDetails();

    // A local boarding record never claims that its queued evidence reached the server.
    expect(await screen.findByText(/1 waiting to send/)).toBeInTheDocument();
  });

  /** Deck progress opens the first outstanding named person without recording evidence. */
  it("counts people still to board and opens the first outstanding person", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "departure" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.home") }));
    expect(screen.getByText(t("manifest.deck.progress", { count: 0, total: 3 }))).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.start") }));
    expect(screen.getByRole("heading", { level: 2, name: "Priya Shah" })).toBeVisible();
    expect(document.getElementById("missing-divers-grid")).toBeNull();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("counts who is not yet counted back aboard after a dive, in the live page's words", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    expect(screen.getByText(t("manifest.deck.progress", { count: 0, total: 3 }))).toBeVisible();
    expect(screen.getByText("Two-Tank Reef · After dive 1")).toBeVisible();
    expect(screen.queryByRole("link", { name: /^Still to board/ })).toBeNull();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  /**
   * **A blocked diver stays visibly blocked at every checkpoint** on this
   * copy: the row's one status line carries readiness's word in danger ink,
   * at the dock and after a dive alike. It is the snapshot's record of what
   * the desk knew, and a boat with no signal has nowhere else to read it.
   */
  it("keeps a blocked diver's block on their own row at the dock and after a dive", async () => {
    for (const checkpoint of ["departure", "after_dive_1"] as const) {
      cleanup();
      searchParams = new URLSearchParams({ trip: "trip-1", checkpoint });
      vi.mocked(loadOfflineManifest).mockResolvedValue(
        richEnvelope("trip-1", { readiness: "blocked" }),
      );
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);

      render(<OfflineManifestView />);
      await openPersonDetails();

      const row = document.getElementById("offline-roll-call-diver-priya");
      if (!row) throw new Error("Priya's row missing");
      const line = row.querySelector("h3")?.parentElement?.nextElementSibling;
      expect(line, checkpoint).toHaveClass("text-danger");
      expect(line?.textContent, checkpoint).toContain("Blocked");
      expect(row.textContent, checkpoint).not.toContain("when saved");
    }
  });

  /**
   * **After a dive, the one red is the diver not back** (layer 4 review,
   * dde-a F2). A blocked diver the crew boarded at the dock keeps every word
   * of their block on the status line, in plain ink; danger ink there would
   * compete with the row that means somebody has not come back.
   */
  for (const [afterDive, red] of [
    ["boarded", false],
    ["not_boarded", true],
  ] as const) {
    it(`inks a blocked diver boarded at the dock and recorded ${afterDive} after dive 1 ${red ? "as the alarm" : "plainly"}`, async () => {
      searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
      const event = (
        checkpoint: "departure" | "after_dive_1",
        status: "boarded" | "not_boarded",
      ) => ({
        clientEventId: `evt-${checkpoint}`,
        snapshotId: "snap-trip-1",
        snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
        tripId: "trip-1",
        bookingId: "diver-priya",
        checkpoint,
        status,
        occurredAt: new Date(FROZEN_MS).toISOString(),
        syncStatus: "pending" as const,
      });
      vi.mocked(loadOfflineManifest).mockResolvedValue(
        richEnvelope(
          "trip-1",
          { readiness: "blocked" },
          { events: [event("departure", "boarded"), event("after_dive_1", afterDive)] },
        ),
      );
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);

      render(<OfflineManifestView />);
      await openPersonDetails();

      const row = document.getElementById("offline-roll-call-diver-priya");
      if (!row) throw new Error("Priya's row missing");
      const line = row.querySelector("h3")?.parentElement?.nextElementSibling;
      if (red) {
        expect(line).toHaveClass("text-danger");
      } else {
        expect(line).not.toHaveClass("text-danger");
        expect(line).toHaveClass("text-ink");
        // Every word of the block stays; only the ink changed.
        expect(line?.textContent).toContain("Blocked");
      }
    });
  }

  /**
   * **A released seat reads as one on the only copy at the rail** (`dive-domain-expert` review
   * 20260911). The dock copy carried one booking
   * signal — the counter's arrival — so a diver the desk wrote off at 07:20
   * looked exactly like one still walking down the pier to a crew with no
   * signal. The qualifier is the point: this copy cannot know the desk has
   * since put them back, and a stale copy reading as current is the one lie a
   * roll-call surface must not tell.
   */
  it("says which seat the counter released, and still lets the crew board them", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "departure" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1", { notHere: true }));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    const row = document.getElementById("offline-roll-call-diver-priya");
    if (!row) throw new Error("Priya's row missing");
    expect(row).toHaveTextContent("Not here");
    // It refuses nothing: the crew tap boards a body they can see, and the
    // rail takes the released seat back when the event syncs.
    expect(within(row).getByRole("button", { name: "Mark boarded" })).toBeEnabled();
  });

  /**
   * **The diver's own "running late" on the dock copy**: the one
   * phone at the rail with no signal is where a missing name most needs it.
   * Quiet text, gone once this device boards them, and never at a checkpoint
   * after a dive.
   */
  it("says a diver is running late on the dock row, until they are boarded", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "departure" });
    const saved = richEnvelope("trip-1", { runningLateAt: "2026-08-01T11:42:00.000Z" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();
    const row = document.getElementById("offline-roll-call-diver-priya");
    if (!row) throw new Error("Priya's row missing");
    // On the row's one status line, after the state it never replaces (B01):
    // the line still starts with what roll call says, and nobody called.
    const line = row.querySelector("h3")?.parentElement?.nextElementSibling;
    expect(line?.textContent).toMatch(/Running late, said 7:42\sAM/);
    expect(line?.textContent).not.toMatch(/^Running late/);
    expect(line?.textContent).not.toMatch(/^Boarded/);
    cleanup();

    const boarded: OfflineManifestEnvelope = {
      ...saved,
      events: [
        {
          clientEventId: "evt-late",
          snapshotId: saved.snapshot.snapshotId,
          snapshotSavedAt: saved.snapshot.savedAt,
          tripId: "trip-1",
          bookingId: "diver-priya",
          checkpoint: "departure",
          status: "boarded",
          occurredAt: new Date(FROZEN_MS).toISOString(),
          syncStatus: "pending",
        },
      ],
    };
    vi.mocked(loadOfflineManifest).mockResolvedValue(boarded);
    render(<OfflineManifestView />);
    await openPersonDetails();
    expect(screen.queryByText(/Running late/)).toBeNull();
  });

  it("never says running late after a dive", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", { runningLateAt: "2026-08-01T11:42:00.000Z" }),
    );
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();
    expect(screen.queryByText(/Running late/)).toBeNull();
  });

  it("says nothing on a copy where nobody was written off", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "departure" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    expect(screen.queryByText(/Not here/)).toBeNull();
  });

  it("keeps all device controls in the collapsed On this phone group", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    const heading = screen.getByRole("heading", { name: "On this phone" });
    const disclosure = heading.closest("details");
    expect(disclosure).not.toBeNull();
    expect((disclosure as HTMLDetailsElement).open).toBe(false);
  });
});

/**
 * Decision 4 of ADR 20260827-the-departure-is-two-working-surfaces: an alarm is
 * earned by a recorded fact. The live page keeps "Mark not back aboard" neutral
 * until somebody records it, so the saved copy does too, or the same control
 * changes colour between the dock and the open water.
 */
describe("OfflineManifestView — after a dive, red only once someone is recorded not back", () => {
  it("draws every unrecorded after-dive exception control, diver and crew, without danger ink", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();
    for (const name of ["Priya Shah", "Dana Divemaster", "Sal Ortiz"]) {
      await openPersonDetails(name);
      openException();
      const control = screen.getByRole("button", { name: "Mark not back aboard" });
      expect(control).toBeVisible();
      expect(control.className).not.toMatch(/danger/);
    }
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("keeps a recorded not-back-aboard loud, crew and diver alike", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
    const saved = richEnvelope("trip-1", { crewCalled: true, crewNotBackAboard: true });
    const priyaMissing: OfflineManifestEnvelope = {
      ...saved,
      events: [
        {
          clientEventId: "evt-missing",
          snapshotId: saved.snapshot.snapshotId,
          snapshotSavedAt: saved.snapshot.savedAt,
          tripId: "trip-1",
          bookingId: "diver-priya",
          checkpoint: "after_dive_1",
          status: "not_boarded",
          occurredAt: new Date(FROZEN_MS).toISOString(),
          syncStatus: "pending",
        },
      ],
    };
    vi.mocked(loadOfflineManifest).mockResolvedValue(priyaMissing);
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();
    for (const name of ["Priya Shah", "Sal Ortiz"]) {
      await openPersonDetails(name);
      openException();
      const recorded = screen.getByRole("button", { name: "Not back aboard" });
      expect(recorded).toBeVisible();
      expect(recorded.className).toContain("text-danger");
    }
    // Dana's independent aboard result never borrows another person's alarm.
    await openPersonDetails("Dana Divemaster");
    openException();
    const quiet = screen.getByRole("button", { name: "Mark not back aboard" });
    expect(quiet.className).not.toMatch(/danger/);
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });
});

/**
 * DOM-H3. The dock copy and the live manifest read the same rows through the
 * same predicate and the same word list (`isNotBackAboard` / `rollCallLabel` in
 * src/lib/boarding/manifests.ts, `rollCallLabelText` in src/i18n/manifest-labels.ts), so
 * neither can describe a diver in the water as settled while the other alarms.
 */
describe("OfflineManifestView — the two meanings of not_boarded, worded the same as online", () => {
  function envelopeWithServerResult(
    checkpoint: "departure" | "after_dive_1",
    rollCall: NonNullable<
      OfflineManifestPayload["manifests"][number]["divers"][number]["rollCall"]
    >,
  ) {
    const base = richEnvelope("trip-1", { crewCalled: true });
    return {
      ...base,
      snapshot: {
        ...base.snapshot,
        manifests: base.snapshot.manifests.map((manifest) =>
          manifest.checkpoint === checkpoint
            ? {
                ...manifest,
                divers: manifest.divers.map((diver) =>
                  diver.bookingId === "diver-priya" ? withSavedMark({ ...diver, rollCall }) : diver,
                ),
              }
            : manifest,
        ),
      },
    };
  }

  it("says “not back aboard” after a dive, and keeps the checkpoint open", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "after_dive_1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      envelopeWithServerResult("after_dive_1", {
        state: "not_boarded",
        occurredAt: new Date(FROZEN_MS).toISOString(),
        recordedByName: "Dana Divemaster",
      }),
    );
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    const priya = within(document.getElementById("offline-roll-call-diver-priya") as HTMLElement);
    // Both the state pill beside her name and the control below it.
    expect(priya.getAllByText("Not back aboard")).toHaveLength(2);
    expect(priya.queryByText("Not boarded")).not.toBeInTheDocument();
    expect(priya.queryByText("Not boarded ☑️")).not.toBeInTheDocument();
    // The whole roster has a result and the crew were counted — and it still
    // does not read complete, because one diver has not come back.
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.home") }));
    expect(screen.queryByText(t("manifest.deck.complete"))).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("manifest.deck.attention") })).toBeVisible();
  });

  it("keeps the dock's own wording — and its done-check — at departure", async () => {
    searchParams = new URLSearchParams({ trip: "trip-1", checkpoint: "departure" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      envelopeWithServerResult("departure", {
        state: "not_boarded",
        occurredAt: new Date(FROZEN_MS).toISOString(),
        recordedByName: "Dana Divemaster",
      }),
    );
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);

    render(<OfflineManifestView />);
    await openPersonDetails();

    const priya = within(document.getElementById("offline-roll-call-diver-priya") as HTMLElement);
    expect(priya.getAllByText("Not boarded")).toHaveLength(2);
    // Left ashore is a diver accounted for, so this one *is* a settled
    // result — carrying the undo-bearing aria-label, same reasoning as the
    // boarded control above (an aria-label replaces the accessible name,
    // it does not append to the visible words).
    const settled = priya.getByRole("button", { name: "Not boarded — tap again to undo" });
    expect(settled).toHaveTextContent("Not boarded");
    expect(settled.querySelector("svg[aria-hidden='true']")).not.toBeNull();
    expect(screen.queryByText("Not back aboard")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.home") }));
    expect(await screen.findByText(t("manifest.deck.complete"))).toBeVisible();
  });
});

/** Selected reference facts retain the live disclosure grammar and held-identity privacy. */
describe("the row grammar the live manifest already reads", () => {
  beforeEach(() => {
    searchParams = new URLSearchParams({ trip: "trip-1" });
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
  });

  it("puts a diver's contact and gear behind the same disclosure, under the same words", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));

    render(<OfflineManifestView />);
    await openPersonDetails();

    const summary = screen.getAllByText("Contact & gear")[0];
    if (!summary) throw new Error("no facts disclosure");
    const details = summary.closest("details");
    expect(details).not.toBeNull();
    // Shut at rest, and holding the facts rather than sitting beside them.
    expect(details?.open).toBe(false);
    expect(within(details as HTMLElement).getByText("Anil Shah · +1-305-555-0177")).toBeTruthy();
  });

  it("says a held seat's details wait for confirmation, rather than 'Not on file' (issue #1690)", async () => {
    // `serializeManifests` saved this seat with the matched person's contact
    // cleared; the identity code on its blockers is how the copy knows why.
    const envelope = richEnvelope("trip-1", { readiness: "blocked" });
    for (const manifest of envelope.snapshot.manifests) {
      manifest.divers = manifest.divers.map((diver) =>
        diver.bookingId === "diver-priya"
          ? {
              ...diver,
              emergencyContactName: null,
              emergencyContactPhone: null,
              readiness: {
                status: "blocked",
                blockers: [
                  {
                    code: "identity_unconfirmed",
                    text: "Matched to this record on a guess: confirm who this is on the roster before boarding.",
                  },
                ],
              },
            }
          : diver,
      );
    }
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope);

    render(<OfflineManifestView />);
    await openPersonDetails();

    const summary = screen.getAllByText("Contact & gear")[0];
    const details = summary?.closest("details") as HTMLElement;
    expect(
      within(details).getByText(
        "Their contact, age, and other details wait until the desk confirms who this is.",
      ),
    ).toBeTruthy();
    expect(within(details).queryByText("Not on file")).toBeNull();
  });

  it("reads the saved withheld flag, whatever the blockers say", async () => {
    // The flag is what the save wrote; a seat it marks withheld says so even
    // when the identity code is not the blocker it kept.
    const envelope = richEnvelope("trip-1", { readiness: "blocked" });
    for (const manifest of envelope.snapshot.manifests) {
      manifest.divers = manifest.divers.map((diver) =>
        diver.bookingId === "diver-priya"
          ? {
              ...diver,
              identityWithheld: true,
              emergencyContactName: null,
              emergencyContactPhone: null,
              readiness: {
                status: "blocked",
                blockers: [{ code: "readiness_unavailable", text: "Readiness unavailable." }],
              },
            }
          : diver,
      );
    }
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope);

    render(<OfflineManifestView />);
    await openPersonDetails();

    const summary = screen.getAllByText("Contact & gear")[0];
    const details = summary?.closest("details") as HTMLElement;
    expect(
      within(details).getByText(
        "Their contact, age, and other details wait until the desk confirms who this is.",
      ),
    ).toBeTruthy();
  });

  it("draws the unrecorded exception as the live page does, in its panel", async () => {
    // Demoted by where it is — behind the person's panel — not by
    // losing its box: inside the panel it is the plain bordered control the
    // live `RollCallExceptionControl` draws, a full dock-sized target in
    // foreground ink.
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));

    render(<OfflineManifestView />);
    await openPersonDetails();

    const exception = screen.getAllByRole("button", { name: "Mark not boarded" })[0];
    if (!exception) throw new Error("no exception control");
    expect(exception.closest("details[data-roll-call-exception]")).not.toBeNull();
    expect(borderUtilities(exception.className)).toContain("border-border-strong");
    expect(exception.className).not.toContain("text-muted");
    expect(exception.className).not.toContain("danger");
    expect(exception.className).toContain("min-h-14");
  });

  it("gives the box back when the exception control is the row's only one", async () => {
    // A blocked diver at the dock cannot board, so this is the whole row —
    // and a lone control with no box reads as decoration.
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", { readiness: "blocked" }),
    );

    render(<OfflineManifestView />);
    await openPersonDetails();

    expect(screen.queryByRole("button", { name: "Mark boarded" })).not.toBeInTheDocument();
    const exception = screen.getAllByRole("button", { name: "Mark not boarded" })[0];
    if (!exception) throw new Error("no exception control");
    expect(borderUtilities(exception.className)).not.toEqual([]);
  });
});
