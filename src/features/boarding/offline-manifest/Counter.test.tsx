// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendOfflineArrival,
  appendOfflineRollCall,
  loadOfflineManifest,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import { navigateTo } from "@/test/client-navigation";
import { openPastTheHold } from "@/test/deck-hold";
import { instance } from "@/test/narrow";
import { OfflineManifestView } from "./OfflineManifestView";
import { FROZEN_MS, identityResponse, richEnvelope, setOnline } from "./view-fixtures.test-support";

const staff = staffTranslator("en-US");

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

/** The counter is saved reference under Deck Details, separate from person recording. */
async function openDeckDetails() {
  await screen.findByRole("heading", { name: "Roll call" });
  const summary = screen.getByText("More", { selector: "summary" });
  if (!summary.closest("details")?.open) fireEvent.click(summary);
}

/**
 * **The counter on the offline shell** (ADR 20260907-the-counter-survives-offline).
 *
 * The section shares a page with the roll call, which is exactly why it is
 * tested here rather than only in the domain layer: what has to hold is that
 * the two lists stay two lists, and that a tap on one never reaches the other's
 * writer.
 */
describe("OfflineManifestView — the counter", () => {
  beforeEach(() => {
    navigateTo("/offline-manifest", { trip: "trip-1" });
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
  });

  it("offers a check-in on a ready seat, and says which act it is", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    const row = within(counter).getByRole("button", { name: /Priya Shah/ });
    // The visible word, not a screen-reader label: this page's *other* list
    // boards people, and a row that is a name beside a circle does not say
    // which of the two questions it answers.
    expect(row).toHaveTextContent("Check in");
    expect(row).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps a long full name on its arrival action and queues that person's seat", async () => {
    const fullName = "María Fernanda de los Ángeles Rodríguez-Sánchez";
    const envelope = richEnvelope("trip-1");
    for (const manifest of envelope.snapshot.manifests) manifest.divers[0].fullName = fullName;
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope);
    vi.mocked(appendOfflineArrival).mockResolvedValue(envelope);
    render(<OfflineManifestView />);
    await openDeckDetails();
    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    const row = within(counter).getByRole("button", { name: `${fullName} Check in` });
    expect(within(row).getByText(fullName, { exact: true })).toBeVisible();
    fireEvent.click(row);
    await waitFor(() =>
      expect(appendOfflineArrival).toHaveBeenCalledWith("trip-1", {
        bookingId: "diver-priya",
        status: "arrived",
        retractsClientEventId: undefined,
      }),
    );
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("queues an arrival, never a roll call, when the counter row is tapped", async () => {
    setOnline(false);
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    vi.mocked(appendOfflineArrival).mockResolvedValue(
      richEnvelope(
        "trip-1",
        {},
        {
          arrivalEvents: [
            {
              clientEventId: "arrival-1",
              snapshotId: "snap-trip-1",
              snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
              tripId: "trip-1",
              bookingId: "diver-priya",
              status: "arrived",
              occurredAt: new Date(FROZEN_MS).toISOString(),
              syncStatus: "pending",
            },
          ],
        },
      ),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    fireEvent.click(within(counter).getByRole("button", { name: /Priya Shah/ }));

    await waitFor(() =>
      expect(vi.mocked(appendOfflineArrival)).toHaveBeenCalledWith("trip-1", {
        bookingId: "diver-priya",
        status: "arrived",
        retractsClientEventId: undefined,
      }),
    );
    // The rule this whole feature is built around, asserted where a finger
    // lands: the desk's tap reaches the desk's writer and nothing else.
    expect(vi.mocked(appendOfflineRollCall)).not.toHaveBeenCalled();

    const settled = await within(
      screen.getByRole("region", { name: staff("shared.offlineManifest.single.counter.heading") }),
    ).findByRole("button", { name: /Priya Shah/ });
    expect(settled).toHaveAttribute("aria-pressed", "true");
    expect(settled).toHaveTextContent("Checked in");
  });

  it("retracts by naming the arrival it undoes", async () => {
    const queued = {
      clientEventId: "arrival-1",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
      tripId: "trip-1",
      bookingId: "diver-priya",
      status: "arrived" as const,
      occurredAt: new Date(FROZEN_MS).toISOString(),
      syncStatus: "pending" as const,
    };
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", {}, { arrivalEvents: [queued] }),
    );
    vi.mocked(appendOfflineArrival).mockResolvedValue(richEnvelope("trip-1"));
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    fireEvent.click(within(counter).getByRole("button", { name: /Priya Shah/ }));

    await waitFor(() =>
      expect(vi.mocked(appendOfflineArrival)).toHaveBeenCalledWith("trip-1", {
        bookingId: "diver-priya",
        status: "cleared",
        // The compare-and-set's other half: without this the server can only
        // fall back to a timestamp comparison, which a retraction stamped at
        // tap time always wins.
        retractsClientEventId: "arrival-1",
      }),
    );
  });

  /**
   * A seat readiness refuses gets no control at all — the live counter's own
   * grammar, and the alternative is offering a tap the server refuses the
   * moment the batch lands.
   */
  it("shows a blocked seat's reason instead of a control", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", { readiness: "blocked" }),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    expect(within(counter).queryByRole("button", { name: /Priya Shah/ })).not.toBeInTheDocument();
    expect(within(counter).getByText("Priya Shah")).toBeInTheDocument();
  });

  /**
   * **A seat the desk released gets no control either, and for the other
   * reason**. `bookings.status` is `no_show`, so `checkInBooking`
   * answers `not_bookable` the moment the batch reaches signal — and the
   * sentence the row then wore said the booking was cancelled, which is not
   * what happened to it. Nobody cancelled anything: the diver did not turn up
   * and somebody at the desk said so.
   *
   * Both halves in one spec on purpose. The desk's control goes and the boat's
   * stays: a change that threads this flag through the shared diver record and
   * reads it in both sections takes the crew's tap away too, and a crew member
   * looking at a body is the strongest evidence this product has.
   */
  /** Layer 3 review (dde-1 F3): turned away is not "not here", on the counter half too. */
  it("badges a seat the desk turned away as turned away", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", { notHere: true, turnedAway: true }),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();
    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    // One status line, no "when saved": the page's banner says that once (B01).
    expect(within(counter).getByText("Turned away")).toBeInTheDocument();
    expect(within(counter).queryByText("Not here")).toBeNull();
    expect(within(counter).queryByRole("button", { name: /Priya Shah/ })).not.toBeInTheDocument();
  });

  it("gives a released seat no check-in, and still lets the crew board them", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1", { notHere: true }));
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    expect(within(counter).queryByRole("button", { name: /Priya Shah/ })).not.toBeInTheDocument();
    expect(within(counter).getByText("Priya Shah")).toBeInTheDocument();
    // The desk's record on the row's one status line, in plain ink: a release
    // is not a block (B01).
    const why = within(counter).getByText("Not here");
    expect(why).not.toHaveClass("text-danger");
    // Readiness was clearing her, so the blocked word is not the reason the
    // control is gone and must not be borrowed as one.
    expect(within(counter).queryByText(/Blocked/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Priya Shah" }));
    });
    expect(screen.getByRole("button", { name: "Record Priya Shah aboard" })).toBeEnabled();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });
});

/**
 * **What the counter says when it is not simply working** — the three readings
 * a domain review found the first cut telling short: a refusal
 * with no name on it, a saved answer wearing no "when saved", and a flat list
 * that buried the work.
 */
describe("OfflineManifestView — the counter's harder readings", () => {
  beforeEach(() => {
    navigateTo("/offline-manifest", { trip: "trip-1" });
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
  });

  function rejected(reason: string) {
    return {
      clientEventId: "arrival-1",
      snapshotId: "snap-trip-1",
      snapshotSavedAt: new Date(FROZEN_MS).toISOString(),
      tripId: "trip-1",
      bookingId: "diver-priya",
      status: "arrived" as const,
      occurredAt: new Date(FROZEN_MS).toISOString(),
      syncStatus: "rejected" as const,
      rejectionReason: reason,
    };
  }

  /**
   * The scenario the reviewer named: 07:40 no signal, the divemaster checks
   * Diego in; 07:55 a refund posts and readiness stops clearing him; 08:05 the
   * batch syncs. Without this the row is back to "Check in" with no name and no
   * reason, the staffer reads it as the tablet dropping the tap, and taps again.
   */
  it("names the person and the reason when the server refused the tap", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", {}, { arrivalEvents: [rejected("not_ready")] }),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    // The refusal stands: the row is back to offering the tap, which is what
    // keeps "Checked in" off a seat the counter refused.
    expect(within(counter).getByRole("button", { name: /Priya Shah/ })).toHaveTextContent(
      "Check in",
    );
    expect(
      within(counter).getByText(/readiness stopped clearing them after you tapped/),
    ).toBeInTheDocument();
  });

  /**
   * **One code, two events, and the sentence says both**.
   * `checkInBooking` answers `not_bookable` for a cancelled seat *and* for one
   * the desk released, and this is the reading the released case actually
   * reaches: the copy was saved at 07:05 with the seat still on the list, the
   * desk wrote the diver off at 07:20, and the tap made at 07:40 syncs into a
   * refusal. The words used to say the booking was cancelled, about a booking
   * nobody had cancelled.
   */
  it("names both ways a refused seat can have left the list", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", {}, { arrivalEvents: [rejected("not_bookable")] }),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    expect(within(counter).getByText(/no longer on the boat’s list/)).toBeInTheDocument();
    expect(
      within(counter).getByText(/canceled or marked not here at the desk/),
    ).toBeInTheDocument();
    // Still told apart from a readiness hold, which is the distinction this
    // row's sentence has always carried.
    expect(within(counter).queryByText(/readiness stopped clearing them/)).toBeNull();
  });

  it("says a refused undo left the seat checked in because the crew boarded them", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope(
        "trip-1",
        {},
        { arrivalEvents: [{ ...rejected("boarded"), status: "cleared" as const }] },
      ),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    expect(within(counter).getByText(/the crew recorded them aboard/)).toBeInTheDocument();
  });

  it("sends a refusal it has no words for to the live counter", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", {}, { arrivalEvents: [rejected("trip_departed")] }),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    expect(
      within(counter).getByText(staff("shared.offlineManifest.single.counter.refusedGeneric")),
    ).toBeInTheDocument();
    expect(within(counter).queryByText(/readiness stopped clearing them/)).toBeNull();
  });

  /**
   * A reading that came off the saved copy is the copy talking. The page's
   * banner says once that this is a saved copy and when it was saved, so the
   * row says "Checked in" and nothing more.
   */
  it("says a saved check-in plainly, the banner carrying the copy's age", async () => {
    const envelope = richEnvelope("trip-1");
    for (const manifest of envelope.snapshot.manifests) {
      for (const diver of manifest.divers) diver.checkedIn = true;
    }
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope);
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    const row = within(counter).getByRole("button", { name: /Priya Shah/ });
    expect(row).toHaveTextContent("Checked in");
    expect(row).not.toHaveTextContent("when saved");
    expect(screen.getAllByText(/^Saved /).length).toBeGreaterThan(0);
  });

  it("marks a queued check-in as this device's own, and as unsent", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope(
        "trip-1",
        {},
        {
          arrivalEvents: [{ ...rejected("x"), syncStatus: "pending", rejectionReason: undefined }],
        },
      ),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const row = within(
      screen.getByRole("region", { name: staff("shared.offlineManifest.single.counter.heading") }),
    ).getByRole("button", {
      name: /Priya Shah/,
    });
    expect(row).toHaveTextContent("Checked in");
    expect(row).toHaveTextContent("waiting to send");
    expect(row).not.toHaveTextContent("when saved");
  });

  it("says a blocked seat's reasons on its status line, in danger ink", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", { readiness: "blocked" }),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    const name = within(counter).getByText("Priya Shah");
    const line = instance(name.nextElementSibling, HTMLElement);
    expect(line).toHaveClass("text-danger");
    expect(line.textContent).not.toBe("");
    expect(line).not.toHaveTextContent("when saved");
  });

  /**
   * `isSettledAtCounter`'s own precedence, borrowed from the live queue: a seat
   * that is through and still cleared sinks, so the rows anybody can act on
   * stay at the top. On a twenty-four-diver morning the flat roster put
   * eighteen receipts above the eight rows that were work.
   */
  it("sinks a settled seat below one still to come", async () => {
    const envelope = richEnvelope("trip-1", { withCarriedNotBoarded: true });
    for (const manifest of envelope.snapshot.manifests) {
      const priya = manifest.divers.find((diver) => diver.bookingId === "diver-priya");
      if (priya) priya.checkedIn = true;
    }
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope);
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    const names = within(counter)
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");
    // Marcus is still to come and comes first; Priya is settled and sinks,
    // though she is first in roster order.
    expect(names[0]).toContain("Marcus Reed");
    expect(names[1]).toContain("Priya Shah");
  });

  /**
   * `counterIsDone`'s other half: the counter is as finished with a
   * released seat as with a receipt, so that sinks too. Keyed off `settled`
   * alone, the one row on the screen with no tap left on it sat at the top of
   * the working list — a name in a queue of names needing nothing, which is
   * exactly the noise the ordering exists to take away.
   *
   * Read off the list items rather than the buttons: a released row has no
   * control, which is the point of the change this pins.
   */
  it("sinks a released seat below one still to come", async () => {
    vi.mocked(loadOfflineManifest).mockResolvedValue(
      richEnvelope("trip-1", { notHere: true, withCarriedNotBoarded: true }),
    );
    render(<OfflineManifestView />);
    await openDeckDetails();

    const counter = screen.getByRole("region", {
      name: staff("shared.offlineManifest.single.counter.heading"),
    });
    const rows = within(counter)
      .getAllByRole("listitem")
      .map((item) => item.textContent ?? "");
    expect(rows[0]).toContain("Marcus Reed");
    expect(rows[1]).toContain("Priya Shah");
  });

  /**
   * An hour past the scheduled departure the desk is done and the crew is at
   * the rail. Anything already queued still syncs — this hides the section, it
   * does not refuse an act somebody really made (`offlineCounterIsOver`).
   */
  it("stands down once the boat has gone, leaving the roll call at the top", async () => {
    const envelope = richEnvelope("trip-1");
    for (const manifest of envelope.snapshot.manifests) {
      manifest.trip.startsAt = new Date(FROZEN_MS - 3 * 60 * 60 * 1000).toISOString();
    }
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope);
    render(<OfflineManifestView />);
    await openDeckDetails();

    expect(
      screen.queryByRole("region", {
        name: staff("shared.offlineManifest.single.counter.heading"),
      }),
    ).not.toBeInTheDocument();
    // The roll call it was sitting on top of is still there.
    expect(screen.getByRole("heading", { name: "Roll call" })).toBeVisible();
    expect(screen.getByRole("button", { name: staff("manifest.deck.start") })).toBeVisible();
  });
});
