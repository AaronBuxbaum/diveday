// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendOfflineRollCall,
  listOfflineManifests,
  loadOfflineManifest,
  readDiscardedOfflineRecords,
  syncOfflineManifest,
} from "@/features/boarding/offline";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { mapNonEmpty } from "@/lib/platform/non-empty-list";
import { navigateTo } from "@/test/client-navigation";
import { openPastTheHold } from "@/test/deck-hold";
import { instance } from "@/test/narrow";
import { OfflineManifestView } from "./OfflineManifestView";
import { FROZEN_MS, identityResponse, richEnvelope, setOnline } from "./view-fixtures.test-support";

vi.mock("@/features/boarding/offline", async () => ({
  offlineStoragePersistence: vi.fn().mockResolvedValue(undefined),
  beginOfflineTenantVerificationRound: vi.fn().mockResolvedValue(1),
  // The real class, not a stand-in: the view branches on
  // `error instanceof OfflineManifestError` and then on `error.code`, so a
  // duplicate declared here would make every refusal fall through to the
  // generic message and the copy tests below would assert nothing.
  OfflineManifestError: (
    await vi.importActual<typeof import("@/features/boarding/offline")>(
      "@/features/boarding/offline",
    )
  ).OfflineManifestError,
  // The counter's queue is a *different* writer from roll call's, and this
  // mock keeps them apart so a test can prove which one a tap reached
  // (ADR 20260907-the-counter-survives-offline).
  appendOfflineArrival: vi.fn(),
  appendOfflineRollCall: vi.fn(),
  listOfflineManifests: vi.fn(),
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
  subscribeOfflineManifestChanges: vi.fn(() => () => {}),
}));

beforeEach(() => {
  navigateTo("/offline-manifest");
  setOnline(true);
  vi.mocked(listOfflineManifests).mockResolvedValue([]);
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

let language: { mockRestore: () => void } | undefined;

afterEach(() => {
  cleanup();
  language?.mockRestore();
  language = undefined;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const t = staffTranslator("en-US");

/** The saved screen keeps safety facts available through its real Deck doors. */
describe("OfflineManifestView — Deck and saved reference", () => {
  beforeEach(() => {
    navigateTo("/offline-manifest", { trip: "trip-1" });
    vi.mocked(syncOfflineManifest).mockResolvedValue(null);
    vi.mocked(readDiscardedOfflineRecords).mockResolvedValue([]);
  });

  function dressed(envelope: OfflineManifestEnvelope): OfflineManifestEnvelope {
    return {
      ...envelope,
      snapshot: {
        ...envelope.snapshot,
        checklist: { items: [{ id: "item-o2", label: "Emergency oxygen aboard" }] },
        manifests: mapNonEmpty(envelope.snapshot.manifests, (manifest) => ({
          ...manifest,
          crew: manifest.crew.map((member, index) =>
            index === 0 ? { ...member, buddyTeamNames: ["Diego Alvarez", "June Park"] } : member,
          ),
          divers: manifest.divers.map((diver) => ({ ...diver, buddyTeamNames: ["Marcus Reed"] })),
        })),
      },
    };
  }

  async function renderTrip(envelope: OfflineManifestEnvelope) {
    vi.mocked(loadOfflineManifest).mockResolvedValue(envelope);
    render(<OfflineManifestView />);
    await screen.findByRole("heading", { name: t("manifest.deck.title") });
  }

  it("says the pull hint in the language of the phone", async () => {
    language = vi.spyOn(navigator, "language", "get").mockReturnValue("es-ES");
    vi.mocked(loadOfflineManifest).mockResolvedValue(richEnvelope("trip-1"));
    const { container } = render(<OfflineManifestView />);
    const es = staffTranslator("es-ES");
    await screen.findByRole("heading", { name: es("manifest.deck.title") });
    const list = instance(
      container.querySelector("[data-roll-call-surface] > div")?.firstElementChild,
      HTMLElement,
    );
    fireEvent.pointerDown(list, { button: 0, clientY: 10 });
    fireEvent.pointerMove(list, { clientY: 60 });
    expect(screen.getByText("Desliza hacia abajo para sincronizar…")).toBeInTheDocument();
    fireEvent.pointerMove(list, { clientY: 200 });
    expect(screen.getByText("Suelta para sincronizar")).toBeInTheDocument();
  });

  it("warns when this device has an unsent roll-call update", async () => {
    const envelope = richEnvelope("trip-1");
    envelope.events.push({
      clientEventId: "evt-1",
      snapshotId: envelope.snapshot.snapshotId,
      snapshotSavedAt: envelope.snapshot.savedAt,
      tripId: "trip-1",
      bookingId: envelope.snapshot.manifests[0].divers[0].bookingId,
      checkpoint: "departure",
      status: "boarded",
      occurredAt: envelope.snapshot.savedAt,
      syncStatus: "pending",
    });
    await renderTrip(envelope);
    const notice = screen.getByText(t("shared.offlineManifest.reconcile.pendingExpiryWarning"));
    expect(notice.closest('[role="status"]')).toBeInTheDocument();
  });

  function openDetails() {
    const summary = screen.getByText(t("manifest.deck.details"), { selector: "summary" });
    if (!summary.closest("details")?.open) fireEvent.click(summary);
  }

  function selectPerson(name: string) {
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.find") }));
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name }));
    });
    expect(screen.getByRole("heading", { level: 2, name })).toBeVisible();
  }

  function openPersonDetails(name: string) {
    selectPerson(name);
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.exception") }));
  }

  it("opens checkpoint and emergency reference without recording a mark", async () => {
    await renderTrip(richEnvelope("trip-1"));
    openDetails();
    const jump = screen.getByRole("link", { name: "Roll call" });
    expect(jump).toHaveAttribute("href", "#offline-roll-call-context");
    expect(document.getElementById("offline-roll-call-context")).toHaveAttribute("tabindex", "-1");
    fireEvent.click(jump);
    expect(screen.getByRole("navigation", { name: "Roll-call checkpoint" })).toBeVisible();
    expect(screen.getByRole("region", { name: t("manifest.emergency.heading") })).toBeVisible();
    expect(document.getElementById("offline-emergency-reference")).toHaveAttribute(
      "tabindex",
      "-1",
    );
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("shows the boat's papers and safety kit as saved, and nothing for a copy without them", async () => {
    const saved = richEnvelope("trip-1");
    await renderTrip({
      ...saved,
      snapshot: {
        ...saved.snapshot,
        boatSafety: {
          heading: "Mantis I: papers and safety kit",
          lines: [
            { text: "No emergency oxygen aboard", tone: "danger" },
            { text: "AED: pads expire in 12 days", tone: "neutral" },
          ],
        },
      },
    });
    openDetails();
    const region = screen.getByRole("region", { name: "Mantis I: papers and safety kit" });
    expect(within(region).getByText("No emergency oxygen aboard")).toBeVisible();
    expect(within(region).getByText("AED: pads expire in 12 days")).toBeVisible();
    cleanup();
    await renderTrip(richEnvelope("trip-1"));
    openDetails();
    expect(screen.queryByRole("region", { name: /papers and safety kit/ })).toBeNull();
  });

  it("keeps discarded queued changes visible before opening Details", async () => {
    vi.mocked(readDiscardedOfflineRecords).mockResolvedValue([
      {
        noticeId: "notice-trip-9",
        tripId: "trip-9",
        tripTitle: "Morning Two-Tank",
        shopName: "Reef Runners",
        shopSlug: "blue-mantis",
        pendingEvents: 2,
        discardedAt: new Date(FROZEN_MS).toISOString(),
      },
    ]);
    await renderTrip(richEnvelope("trip-1"));
    expect(await screen.findByText(t("shared.offlineManifest.discarded.heading"))).toBeVisible();
    expect(screen.getByText(/Morning Two-Tank/)).toBeVisible();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("states expiry before Details and refuses both a selected guest and crew record", async () => {
    await renderTrip(
      richEnvelope("trip-1", {}, { expiresAt: new Date(FROZEN_MS - 1000).toISOString() }),
    );
    const expiry = screen
      .getAllByRole("status")
      .find((element) => element.textContent?.includes("This saved copy has expired"));
    expect(expiry).toBeVisible();
    selectPerson("Priya Shah");
    const guest = screen.getByRole("button", { name: "Record Priya Shah aboard" });
    expect(guest).toBeDisabled();
    fireEvent.click(guest);
    selectPerson("Sal Ortiz");
    const crew = screen.getByRole("button", { name: "Record Sal Ortiz aboard" });
    expect(crew).toBeDisabled();
    fireEvent.click(crew);
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("keeps a missing named crew report open and offers no routine recording action", async () => {
    navigateTo("/offline-manifest", { trip: "trip-1", checkpoint: "after_dive_1" });
    await renderTrip(
      richEnvelope("trip-1", {
        withCarriedNotBoarded: true,
        crewCalled: true,
        crewNotBackAboard: true,
      }),
    );
    expect(screen.getByRole("button", { name: t("manifest.deck.review") })).toBeVisible();
    selectPerson("Sal Ortiz");
    expect(screen.getByText(t("manifest.deck.missing"), { exact: true })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Record Sal Ortiz aboard" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.exception") }));
    const crew = screen.getByRole("region", {
      name: t("shared.offlineManifest.single.crewHeading"),
    });
    expect(within(crew).getByText("Not back aboard", { exact: true, selector: "p" })).toBeVisible();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("selects only the named guest and keeps their emergency contact in the reference disclosure", async () => {
    await renderTrip(dressed(richEnvelope("trip-1", { withCarriedNotBoarded: true })));
    openPersonDetails("Priya Shah");
    expect(screen.queryByRole("heading", { name: "Marcus Reed" })).not.toBeInTheDocument();
    const facts = screen.getByText(t("manifest.diverFactsSummary"));
    fireEvent.click(facts);
    expect(screen.getByText("Anil Shah · +1-305-555-0177", { exact: true })).toBeVisible();
    expect(screen.getByText("Buddy team: Marcus Reed", { exact: true })).toBeVisible();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("keeps a blocked counter seat untappable while its Deck reference remains available", async () => {
    await renderTrip(richEnvelope("trip-1", { readiness: "blocked" }));
    openDetails();
    const counter = screen.getByRole("region", {
      name: t("shared.offlineManifest.single.counter.heading"),
    });
    expect(within(counter).getByText("Priya Shah", { exact: true })).toBeVisible();
    expect(within(counter).queryByRole("button", { name: /Priya Shah/ })).not.toBeInTheDocument();
    openPersonDetails("Priya Shah");
    expect(
      screen.queryByRole("button", { name: "Record Priya Shah aboard" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(t("manifest.diverFactsSummary"))).toBeVisible();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("keeps the checklist and arrival actions distinct from the named presence action", async () => {
    await renderTrip(dressed(richEnvelope("trip-1")));
    openDetails();
    expect(screen.getByRole("button", { name: /Emergency oxygen aboard/ })).toBeVisible();
    const arrival = within(
      screen.getByRole("region", { name: t("shared.offlineManifest.single.counter.heading") }),
    ).getByRole("button", { name: /Priya Shah/ });
    expect(arrival).toHaveTextContent("Check in");
    selectPerson("Priya Shah");
    expect(screen.getByRole("button", { name: "Record Priya Shah aboard" })).toBeVisible();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("keeps the chosen checkpoint explicit and changing it records nothing", async () => {
    await renderTrip(richEnvelope("trip-1"));
    openDetails();
    const nav = screen.getByRole("navigation", { name: "Roll-call checkpoint" });
    expect(
      within(nav).getByRole("button", { name: t("shared.rollCallCheckpoint.departure") }),
    ).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(nav).getByRole("button", { name: "After dive 1" }));
    expect(screen.getByText("Two-Tank Reef · After dive 1", { exact: true })).toBeVisible();
    openDetails();
    expect(screen.getByRole("button", { name: "After dive 1" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("says to tap again with one finger when a palm's press is refused, and records nothing", async () => {
    await renderTrip(richEnvelope("trip-1"));
    selectPerson("Priya Shah");
    await act(async () => {});
    const mark = screen.getByRole("button", { name: "Record Priya Shah aboard" });
    const touch = (type: "pointerDown" | "pointerUp", pointerId: number) =>
      fireEvent[type](document, { pointerId, pointerType: "touch" });
    touch("pointerDown", 1);
    touch("pointerDown", 2);
    fireEvent.click(mark);
    touch("pointerUp", 2);
    touch("pointerUp", 1);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(mark).toHaveAttribute("data-touch-refused");
    expect(await screen.findByText(t("manifest.touchRefused"))).toHaveAttribute("role", "status");
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("preserves complete saved buddy names for a selected crew member", async () => {
    await renderTrip(dressed(richEnvelope("trip-1")));
    openPersonDetails("Dana Divemaster");
    expect(
      screen.getByText("Buddy team: Diego Alvarez and June Park", { exact: true }),
    ).toBeVisible();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });
});

describe("OfflineManifestView — empty saved copies", () => {
  it("explains where the device-wide list comes from when nothing is saved", async () => {
    navigateTo("/offline-manifest");
    vi.mocked(listOfflineManifests).mockResolvedValue([]);
    render(<OfflineManifestView />);
    expect(await screen.findByText(/kept here/)).toBeVisible();
    expect(appendOfflineRollCall).not.toHaveBeenCalled();
  });

  it("points to the live manifest when the requested trip has no saved copy", async () => {
    navigateTo("/offline-manifest", { trip: "trip-1" });
    vi.mocked(loadOfflineManifest).mockResolvedValue(null);
    render(<OfflineManifestView />);
    expect(await screen.findByText(/open the trip’s live manifest/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: t("manifest.deck.start") }),
    ).not.toBeInTheDocument();
  });
});
