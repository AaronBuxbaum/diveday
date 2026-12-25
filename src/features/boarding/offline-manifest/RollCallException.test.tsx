// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendOfflineRollCall,
  loadOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { navigateTo } from "@/test/client-navigation";
import { openPastTheHold } from "@/test/deck-hold";
import { identifySavedRollCall } from "@/test/identified-offline-roll-call";
import { instance } from "@/test/narrow";
import { withSavedMark } from "@/test/saved-roll-call-evidence";
import { OfflineManifestView } from "./OfflineManifestView";
import { FROZEN_MS, identityResponse, richEnvelope, setOnline } from "./view-fixtures.test-support";

function renderedTapFields(
  saved: OfflineManifestEnvelope,
  observedEvidenceIds: string[],
  meetingDay?: number,
) {
  return {
    snapshotId: saved.snapshot.snapshotId,
    snapshotSavedAt: saved.snapshot.savedAt,
    erasureEpochToken: saved.snapshot.erasureEpochToken,
    observedEvidenceIds,
    meetingDay,
    note: undefined,
  };
}

vi.mock("@/features/boarding/offline", async () => ({
  offlineStoragePersistence: vi.fn().mockResolvedValue(undefined),
  // The real class, not a stand-in: the view branches on
  // `error instanceof OfflineManifestError` and then on `error.code`, so a
  // duplicate declared here would make every refusal fall through to the
  // generic message and the copy tests below would assert nothing.
  OfflineManifestError: (
    await vi.importActual<typeof import("@/features/boarding/offline")>(
      "@/features/boarding/offline",
    )
  ).OfflineManifestError,
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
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
  // The version-mismatch banner resolves this on mount; no active
  // worker in jsdom, so "nothing to warn about" is the correct default here.
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
}));

beforeEach(() => {
  navigateTo("/offline-manifest");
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
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

async function openPersonDetails(name = "Priya Shah") {
  await selectPerson(name);
  fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.exception") }));
}

function openException() {
  const panel = document.querySelector<HTMLDetailsElement>("details[data-roll-call-exception]");
  if (!panel) throw new Error("selected person's exception panel missing");
  if (!panel.open) fireEvent.click(instance(panel.querySelector("summary"), HTMLElement));
  return panel;
}

function openDeckDetails() {
  const summary = screen.getByText(t("manifest.deck.details"), { selector: "summary" });
  if (!summary.closest("details")?.open) fireEvent.click(summary);
}

// Roll-call invariants, exercised at the UI
// level. The pure-function guarantees these depend on are covered directly
// in src/lib/boarding/offline-manifests.test.ts and src/features/boarding/offline/store.test.ts;
// these confirm the ported UI honors them rather than adding its own gate.
describe("OfflineManifestView — ported boat affordances (task 72)", () => {
  beforeEach(() => {
    vi.stubGlobal("vibrate", undefined);
    Object.defineProperty(navigator, "vibrate", {
      value: vi.fn(),
      configurable: true,
      writable: true,
    });
  });

  /*
   * ADR 20260815-offline-can-unsay-a-missing-diver. Two rules on the one row
   * that can silence an alarm, and they cost the same on purpose: putting
   * somebody back aboard over a stated "not back aboard" and taking the mark
   * off are both in the person's panel, a deliberate tap away from the list
   * — and taking it off is recorded as a retraction rather than as a
   * sighting nobody made.
   */
  describe("a missing diver can be unsaid, and asserting them aboard cannot be a slip", () => {
    /** Priya, recorded not back aboard after dive 1 on this device. */
    function missingAfterDive() {
      const saved = richEnvelope(
        "trip-1",
        {},
        {
          events: [
            {
              clientEventId: "10000000-0000-4000-8000-000000000001",
              snapshotId: "snap-trip-1",
              snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
              tripId: "trip-1",
              bookingId: "diver-priya",
              checkpoint: "after_dive_1",
              status: "not_boarded",
              meetingDay: 0,
              observedEvidenceIds: [],
              occurredAt: new Date(FROZEN_MS).toISOString(),
              syncStatus: "pending",
            },
          ],
        },
      );
      saved.snapshot.rollCallMeetingDay = 0;
      return saved;
    }

    /**
     * **The regression this exists for** (ADR 20260827-the-departure-is-two-working-surfaces
     * decision 3): a
     * destructive roll-call claim is never one tap from the list. Every row,
     * diver and crew, at the dock and after a dive, missing or not, carries at
     * most one tap of its own — the affirmative circle — and every exception
     * lives in a closed panel. The offline copy drew "Mark not back aboard"
     * under every name until this.
     */
    /**
     * **The missing word keeps an edge on its own row**. Its opaque tint sits within a shade of the
     * not-back row's fill
     * (about 1.05:1), so without a border the pill had no edge in sunlight.
     */
    it("says the missing diver's state on the row's one status line, in danger ink", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      vi.mocked(loadOfflineManifest).mockResolvedValue(missingAfterDive());
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      render(<OfflineManifestView />);
      await openPersonDetails();
      const row = document.getElementById("offline-roll-call-diver-priya");
      // One status line, not a pill; the
      // row's own danger tone stays (`rollCallRowTone`).
      const line = row?.querySelector("h3")?.parentElement?.nextElementSibling;
      expect(line).toBeTruthy();
      expect(line).toHaveClass("text-danger", "font-semibold");
      expect(line?.textContent).toMatch(/^Not back aboard/);
    });

    it("keeps every person's exception behind deliberate navigation at every checkpoint", async () => {
      for (const [checkpoint, saved] of [
        ["departure", richEnvelope("trip-1", { crewCalled: true })],
        ["after_dive_1", richEnvelope("trip-1", { crewCalled: true })],
        ["after_dive_1", missingAfterDive()],
      ] as const) {
        cleanup();
        navigateTo("/offline-manifest", { trip: "trip-1", checkpoint });
        vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
        vi.mocked(syncOfflineManifest).mockResolvedValue(null);
        render(<OfflineManifestView />);
        await screen.findByRole("heading", { name: t("manifest.deck.title") });
        // Home and Find offer navigation only, never a destructive observation.
        expect(screen.queryByRole("button", { name: /Mark not|Confirm .* is aboard/ })).toBeNull();
        const names = saved.snapshot.manifests[0];
        for (const person of [...names.divers, ...names.crew]) {
          await selectPerson(person.fullName);
          expect(
            screen.queryByRole("button", { name: /Mark not|Confirm .* is aboard/ }),
          ).toBeNull();
          expect(document.querySelector("details[data-roll-call-exception]")).toBeNull();
          fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.exception") }));
          const panel = document.querySelector<HTMLDetailsElement>(
            "details[data-roll-call-exception]",
          );
          expect(panel, person.fullName).not.toBeNull();
          expect(panel?.open, person.fullName).toBe(false);
          for (const button of panel?.querySelectorAll("button") ?? [])
            expect(button).not.toBeVisible();
        }
        expect(appendOfflineRollCall).not.toHaveBeenCalled();
      }
    });

    it("puts claiming a missing diver is aboard in her panel, and names her on it", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const saved = missingAfterDive();
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails();

      const confirm = screen.getByRole("button", { name: "Confirm Priya Shah is aboard" });
      const panel = instance(
        confirm.closest("details[data-roll-call-exception]"),
        HTMLDetailsElement,
      );
      expect(panel.open).toBe(false);
      fireEvent.click(
        within(panel).getByText(t("shared.offlineManifest.single.exceptionSummaryRecorded")),
      );
      expect(appendOfflineRollCall).not.toHaveBeenCalled();

      fireEvent.click(confirm);
      await waitFor(() =>
        expect(appendOfflineRollCall).toHaveBeenCalledWith("trip-1", {
          ...renderedTapFields(saved, ["client:10000000-0000-4000-8000-000000000001"], 0),
          bookingId: "diver-priya",
          checkpoint: "after_dive_1",
          status: "boarded",
        }),
      );
    });

    // Inside the panel the retraction and the sighting are
    // opposite acts, and a slip from one onto the other must not write
    // "aboard". The retraction comes first, the sighting below a rule in a
    // group of its own, never the next button down.
    it("puts the retraction first and the sighting apart from it, below a rule", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      vi.mocked(loadOfflineManifest).mockResolvedValue(missingAfterDive());
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);

      render(<OfflineManifestView />);
      await openPersonDetails();
      openException();

      const retract = screen.getByRole("button", { name: "Not back aboard" });
      const confirm = screen.getByRole("button", { name: "Confirm Priya Shah is aboard" });
      expect(
        retract.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const sighting = instance(confirm.closest("[data-roll-call-sighting]"), HTMLElement);
      expect(sighting).not.toBeNull();
      expect(sighting.contains(retract)).toBe(false);
      expect(sighting).toHaveClass("border-t");
      // The sentence for the sighting rides the sighting, not the retraction.
      expect(within(sighting).getByRole("textbox")).toBeInTheDocument();
    });

    // The panel closes when the checkpoint changes, and the
    // draft typed into it must not leak. It waits in the box, rides no mark
    // the rule refuses a sentence on (her own, at the dock), and goes with
    // her next mark that the rule allows one on.
    it("sends a sentence left in a closed panel only with that diver's next allowed mark", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const saved = richEnvelope("trip-1");
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails();
      openException();
      const priya = () =>
        instance(document.getElementById("offline-roll-call-diver-priya"), HTMLElement);
      const nav = () => screen.getByRole("navigation", { name: "Roll-call checkpoint" });

      fireEvent.change(within(priya()).getByRole("textbox"), {
        target: { value: "Last seen surfacing north of the mooring" },
      });
      // Away to the dock, where the panel closes and no sentence is allowed.
      openDeckDetails();
      fireEvent.click(instance(within(nav()).getAllByRole("button")[0], HTMLElement));
      await selectPerson();
      expect(document.querySelector("details[data-roll-call-exception]")).toBeNull();
      // Her own mark at the dock, where the rule allows no sentence.
      fireEvent.click(screen.getByRole("button", { name: "Record Priya Shah aboard" }));
      await waitFor(() => expect(appendOfflineRollCall).toHaveBeenCalledTimes(1));
      expect(vi.mocked(appendOfflineRollCall).mock.calls[0]?.[1]).toMatchObject({
        bookingId: "diver-priya",
        checkpoint: "departure",
        status: "boarded",
      });
      expect(vi.mocked(appendOfflineRollCall).mock.calls[0]?.[1].note).toBeUndefined();

      // Back after the dive: the draft is still Priya's, and goes with her mark.
      openDeckDetails();
      fireEvent.click(within(nav()).getByRole("button", { name: "After dive 1" }));
      await openPersonDetails();
      openException();
      expect(within(priya()).getByRole("textbox")).toHaveValue(
        "Last seen surfacing north of the mooring",
      );
      fireEvent.click(
        within(priya()).getByRole("button", {
          name: t("shared.offlineManifest.single.markNotBackAboard"),
        }),
      );
      await waitFor(() => expect(appendOfflineRollCall).toHaveBeenCalledTimes(2));
      expect(vi.mocked(appendOfflineRollCall).mock.calls[1]?.[1]).toMatchObject({
        bookingId: "diver-priya",
        checkpoint: "after_dive_1",
        status: "not_boarded",
        note: "Last seen surfacing north of the mooring",
      });
    });

    it("draws a missing diver's mark on the row, and gives it no tap", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      vi.mocked(loadOfflineManifest).mockResolvedValue(missingAfterDive());
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);

      render(<OfflineManifestView />);
      await openPersonDetails();

      // The loudest row the product has does not turn green from the list.
      expect(
        screen.queryByRole("button", { name: t("shared.offlineManifest.single.markBoarded") }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: t("manifest.boardedCheckAriaLabel") }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Not back aboard" })).toBeInTheDocument();
    });

    it("takes the mark back off in one tap, as a retraction naming what it undoes", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const saved = missingAfterDive();
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails();
      openException();
      expect(screen.getByText(t("manifest.tapToUndoNotBackAboard"))).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Not back aboard" }));
      await waitFor(() =>
        expect(appendOfflineRollCall).toHaveBeenCalledWith("trip-1", {
          ...renderedTapFields(saved, ["client:10000000-0000-4000-8000-000000000001"], 0),
          bookingId: "diver-priya",
          checkpoint: "after_dive_1",
          status: "cleared",
          // The statement being taken back, by name — without it the server can
          // only compare timestamps, and a retraction stamped at tap time beats
          // everything recorded before now, including another device's "did not
          // come back from the dive" (ADR
          // 20260815-an-offline-retraction-names-its-target).
          retractsClientEventId: "10000000-0000-4000-8000-000000000001",
        }),
      );
    });

    /**
     * And once the server has refused a retraction, the row stops offering it —
     * with the words that are now true.
     *
     * The alarm stays up, which is the point. What must not stay is "Tap 'Not
     * back aboard' again to undo": the refusal means the statement standing is
     * somebody else's, so that undo can never succeed, and a crew member tapping
     * the loudest row's undo into silence three times is how a crew stops
     * trusting the control at all.
     */
    it("stops offering the undo once the server has refused it, and says where to go", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const occurredAt = new Date(FROZEN_MS).toISOString();
      const base = {
        snapshotId: "snap-trip-1",
        snapshotSavedAt: occurredAt,
        tripId: "trip-1",
        bookingId: "diver-priya",
        checkpoint: "after_dive_1" as const,
        occurredAt,
      };
      const saved = richEnvelope(
        "trip-1",
        {},
        {
          events: [
            {
              ...base,
              clientEventId: "10000000-0000-4000-8000-000000000001",
              status: "not_boarded",
              syncStatus: "applied",
            },
            {
              ...base,
              clientEventId: "evt-undo",
              status: "cleared",
              retractsClientEventId: "10000000-0000-4000-8000-000000000001",
              syncStatus: "rejected",
              rejectionReason: "retraction_superseded",
            },
          ],
        },
      );
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails();
      openException();
      // The alarm is still up.
      expect(screen.getByRole("button", { name: "Not back aboard" })).toBeInTheDocument();
      expect(
        screen.getByText(/Recorded on another device or on the live manifest/),
      ).toBeInTheDocument();
      expect(screen.queryByText(/again to undo/)).not.toBeInTheDocument();
    });

    // A retraction only ever undoes what **this device** queued. A missing-diver
    // mark that came off the snapshot was recorded somewhere else — on the live
    // manifest, or on another device — and a `cleared` aimed at it is a blind
    // newest-wins write on the strength of a copy up to a fortnight old
    //. So the row says where to undo it instead.
    it("offers no retraction for a mark this device did not make", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const saved = richEnvelope("trip-1");
      const afterDive = saved.snapshot.manifests.find(
        (manifest) => manifest.checkpoint === "after_dive_1",
      );
      const priya = afterDive?.divers.find((diver) => diver.bookingId === "diver-priya");
      if (!priya) throw new Error("Priya missing from the fixture");
      priya.rollCall = {
        state: "not_boarded",
        occurredAt: new Date(FROZEN_MS).toISOString(),
        recordedByName: "Dana Divemaster",
      };
      withSavedMark(priya);
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails();
      openException();
      expect(
        screen.getByText(/Recorded on another device or on the live manifest/),
      ).toBeInTheDocument();
      expect(screen.queryByText(/again to undo/)).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Not back aboard" }));
      await waitFor(() => expect(appendOfflineRollCall).toHaveBeenCalled());
      expect(appendOfflineRollCall).toHaveBeenCalledWith("trip-1", {
        ...renderedTapFields(saved, priya.rollCallContext?.observedEvidenceIds ?? [], 0),
        bookingId: "diver-priya",
        checkpoint: "after_dive_1",
        status: "not_boarded",
      });
    });

    // The same undo grammar the live manifest has always had on the settled
    // aboard control: re-tapping it retracts the sighting rather than restating
    // it. Same scoping — only a sighting this device recorded.
    it("retracts a boarded mark this device made, rather than restating it", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const saved = richEnvelope(
        "trip-1",
        {},
        {
          events: [
            {
              clientEventId: "10000000-0000-4000-8000-000000000002",
              snapshotId: "snap-trip-1",
              snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
              tripId: "trip-1",
              bookingId: "diver-priya",
              checkpoint: "after_dive_1",
              status: "boarded",
              meetingDay: 0,
              observedEvidenceIds: [],
              occurredAt: new Date(FROZEN_MS).toISOString(),
              syncStatus: "pending",
            },
          ],
        },
      );
      saved.snapshot.rollCallMeetingDay = 0;
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails();
      // The settled control's accessible name is now the undo-bearing
      // aria-label ("Boarded — tap again to undo") rather
      // than its visible "Boarded ☑️" text — an aria-label replaces the
      // computed name outright, it does not append to it.
      fireEvent.click(screen.getByRole("button", { name: t("manifest.boardedCheckAriaLabel") }));
      await waitFor(() =>
        expect(appendOfflineRollCall).toHaveBeenCalledWith("trip-1", {
          ...renderedTapFields(saved, ["client:10000000-0000-4000-8000-000000000002"], 0),
          bookingId: "diver-priya",
          checkpoint: "after_dive_1",
          status: "cleared",
          retractsClientEventId: "10000000-0000-4000-8000-000000000002",
        }),
      );
    });

    /**
     * The crew half of the same tap, asserted rather than assumed. Both halves
     * of one head count reach the same `reTap`, and the value of that is only
     * real if something notices when one of them stops doing it — a divemaster
     * is the person most reliably still in the water, and a retraction of hers
     * that names nothing is the one the server cannot check.
     */
    it("names what a crew retraction undoes, exactly as the diver half does", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const saved = richEnvelope(
        "trip-1",
        { crewCalled: true },
        {
          events: [
            {
              clientEventId: "10000000-0000-4000-8000-000000000003",
              snapshotId: "snap-trip-1",
              snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
              tripId: "trip-1",
              crewPersonId: "crew-dana",
              checkpoint: "after_dive_1",
              status: "not_boarded",
              // Capture time is audit only; the explicit observed basis below establishes correction.
              occurredAt: "2026-08-01T14:30:00.000Z",
              syncStatus: "pending",
            },
          ],
        },
      );
      const prior = identifySavedRollCall(
        saved.snapshot,
        { crewPersonId: "crew-dana" },
        "after_dive_1",
        0,
      );
      saved.events[0].observedEvidenceIds = [prior];
      saved.events[0].meetingDay = 0;
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails("Dana Divemaster");
      openException();
      const crewList = document.getElementById("offline-crew-roll-call");
      if (!crewList) throw new Error("crew list missing");

      fireEvent.click(within(crewList).getByRole("button", { name: "Not back aboard" }));
      await waitFor(() =>
        expect(appendOfflineRollCall).toHaveBeenCalledWith("trip-1", {
          ...renderedTapFields(saved, ["client:10000000-0000-4000-8000-000000000003"], 0),
          crewPersonId: "crew-dana",
          checkpoint: "after_dive_1",
          status: "cleared",
          retractsClientEventId: "10000000-0000-4000-8000-000000000003",
        }),
      );
    });

    // The crew half of the same gate — the people most reliably in the water.
    it("puts claiming a missing crew member is aboard in their panel", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      const saved = richEnvelope(
        "trip-1",
        { crewCalled: true },
        {
          events: [
            {
              clientEventId: "10000000-0000-4000-8000-000000000003",
              snapshotId: "snap-trip-1",
              snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
              tripId: "trip-1",
              crewPersonId: "crew-dana",
              checkpoint: "after_dive_1",
              status: "not_boarded",
              // Capture time is audit only; the explicit observed basis below establishes correction.
              occurredAt: "2026-08-01T14:30:00.000Z",
              syncStatus: "pending",
            },
          ],
        },
      );
      const prior = identifySavedRollCall(
        saved.snapshot,
        { crewPersonId: "crew-dana" },
        "after_dive_1",
        0,
      );
      saved.events[0].observedEvidenceIds = [prior];
      saved.events[0].meetingDay = 0;
      vi.mocked(loadOfflineManifest).mockResolvedValue(saved);
      vi.mocked(syncOfflineManifest).mockResolvedValue(null);
      vi.mocked(appendOfflineRollCall).mockResolvedValue(saved);

      render(<OfflineManifestView />);
      await openPersonDetails("Dana Divemaster");
      openException();
      const crewList = document.getElementById("offline-crew-roll-call");
      if (!crewList) throw new Error("crew list missing");
      const crew = within(crewList);

      expect(
        crew.queryByRole("button", { name: t("manifest.crewMarkAboard") }),
      ).not.toBeInTheDocument();
      const confirm = crew.getByRole("button", { name: /Confirm .* is aboard/ });
      expect(confirm.closest("details[data-roll-call-exception]")).not.toBeNull();
      fireEvent.click(confirm);
      await waitFor(() =>
        expect(appendOfflineRollCall).toHaveBeenCalledWith("trip-1", {
          ...renderedTapFields(saved, ["client:10000000-0000-4000-8000-000000000003"], 0),
          crewPersonId: "crew-dana",
          checkpoint: "after_dive_1",
          status: "boarded",
        }),
      );
    });

    // The device half of ADR 20260815-roll-call-order-is-a-property-of-the-data:
    // a diver marked ashore at the dock with no signal reads "carried" after a
    // dive, so nobody reaches for "Mark not back aboard" to tidy the count and
    // reports a missing diver who is in the car park.
    it("carries an offline dock not-boarded forward instead of reading awaiting", async () => {
      navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
      vi.mocked(loadOfflineManifest).mockResolvedValue(
        richEnvelope(
          "trip-1",
          {},
          {
            events: [
              {
                clientEventId: "evt-dock",
                snapshotId: "snap-trip-1",
                snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
                tripId: "trip-1",
                bookingId: "diver-priya",
                checkpoint: "departure",
                status: "not_boarded",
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
      const row = document.getElementById("offline-roll-call-diver-priya");
      if (!row) throw new Error("Priya's row missing");
      expect(within(row).getByText(/Not boarded · carried/)).toBeInTheDocument();
    });
  });
});
