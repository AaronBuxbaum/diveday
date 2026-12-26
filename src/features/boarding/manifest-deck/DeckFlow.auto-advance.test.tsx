// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { controls, view } from "@/features/boarding/offline-manifest/section-fixtures.test-support";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineRollCallEvent } from "@/lib/boarding/offline-manifests";
import { openPastTheHold } from "@/test/deck-hold";
import { anOfflineRollCallEvent } from "@/test/offline-manifest";
import type { OfflineTripControls } from "./controls";
import { RECEIPT_MS } from "./DeckFlow";
import { DeckRollCall } from "./DeckRollCall";

const staff = staffTranslator("en-US");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const recording = () =>
  vi.fn<OfflineTripControls["record"]>(async () => ({
    ok: true,
    observedAt: "2026-08-01T12:05:00.000Z",
    eventId: "priya-event",
    pending: true,
  }));

function open(record = recording(), current = view()) {
  const ctx = { ...controls(), record };
  render(<DeckRollCall view={current} controls={ctx} details={<p>Boat reference</p>} />);
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.start") }));
  });
  return { record, t: ctx.t };
}

const tap = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
const person = () => screen.getByRole("heading", { level: 2 }).textContent;
const deckScreen = () => document.querySelector("#deck-flow")?.getAttribute("data-deck-screen");

describe("moving on after a receipt", () => {
  it("shows the receipt, then opens the next person and records nobody", async () => {
    const { record } = open();
    await tap("Record Priya Shah aboard");
    await pass(1_199);
    expect(deckScreen()).toBe("receipt");
    expect(person()).toBe("Priya Shah");
    await pass(1);
    expect(deckScreen()).toBe("person");
    expect(person()).toBe("Marcus Reed");
    await pass(60_000);
    expect(person()).toBe("Marcus Reed");
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("does not record the next person on a double tap, and does once the hold ends", async () => {
    const { record } = open();
    await tap("Record Priya Shah aboard");
    await pass(RECEIPT_MS);
    await tap("Record Marcus Reed aboard");
    await pass(599);
    expect(screen.getByRole("button", { name: "Record Marcus Reed aboard" })).toBeDisabled();
    await tap("Record Marcus Reed aboard");
    expect(record).toHaveBeenCalledTimes(1);
    await pass(1);
    await tap("Record Marcus Reed aboard");
    expect(record).toHaveBeenCalledTimes(2);
    expect(record.mock.calls[1]?.[0]).toEqual({ bookingId: "b-marcus" });
  });

  it("holds the next person after a tap on Next person too", async () => {
    const { record } = open();
    await tap("Record Priya Shah aboard");
    await tap("Next person");
    await tap("Record Marcus Reed aboard");
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("keeps the last receipt one tap from undone, and returns to that person", async () => {
    const { record, t } = open();
    await tap("Record Priya Shah aboard");
    await pass(RECEIPT_MS);
    const line = document.querySelector<HTMLElement>("[data-deck-receipt]");
    if (!line) throw new Error("the last receipt is gone");
    expect(line).toHaveTextContent(t("manifest.deck.pendingReceipt"));
    await act(async () => {
      fireEvent.click(within(line).getByRole("button", { name: "Undo Priya Shah’s record" }));
    });
    expect(record.mock.calls[1]).toEqual([
      { bookingId: "b-priya" },
      { status: "cleared", retractsClientEventId: "priya-event" },
    ]);
    expect(person()).toBe("Priya Shah");
    expect(deckScreen()).toBe("person");
    expect(document.querySelector("[data-deck-receipt]")).toBeNull();
  });
});

describe("a tap DiveDay refuses later", () => {
  it.each([
    ["after the Deck moved on", RECEIPT_MS, "Marcus Reed"],
    ["while its receipt shows", 0, "Priya Shah"],
  ])("takes the receipt off the saved copy too, %s", async (_, wait, standing) => {
    const current = view();
    const ctx = { ...controls(), record: recording() };
    const deck = (events: OfflineRollCallEvent[]) => (
      <DeckRollCall
        view={{ ...current, envelope: { ...current.envelope, events } }}
        controls={ctx}
        details={null}
      />
    );
    const { rerender } = render(deck([]));
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.start") }));
    });
    await tap("Record Priya Shah aboard");
    await pass(wait);
    expect(document.querySelector("[data-deck-receipt]")).toHaveTextContent("Priya Shah");
    const refused = anOfflineRollCallEvent({
      clientEventId: "priya-event",
      bookingId: "b-priya",
      syncStatus: "rejected",
      rejectionReason: "not_ready",
    });
    rerender(deck([refused]));
    expect(document.querySelector("[data-deck-receipt]")).toBeNull();
    expect(deckScreen()).toBe("person");
    await pass(60_000);
    expect(person()).toBe(standing);
  });
});

describe("staying on the receipt", () => {
  it("never leaves somebody recorded not back aboard", async () => {
    const { record } = open(recording(), {
      ...view(),
      checkpoint: "after_dive_1",
      isDeparture: false,
    });
    await tap("Not aboard…");
    await tap("Mark not back aboard");
    expect(record).toHaveBeenCalledTimes(1);
    await pass(60_000);
    expect(deckScreen()).toBe("receipt");
    expect(person()).toBe("Priya Shah");
  });

  it("waits while the crew reads the details or stands on a receipt control", async () => {
    open();
    await tap("Record Priya Shah aboard");
    screen.getByRole("button", { name: "Undo Priya Shah’s record" }).focus();
    await pass(60_000);
    expect(person()).toBe("Priya Shah");
  });

  it("waits while More is open", async () => {
    open();
    const more = screen.getByText("Boat reference").closest("details");
    if (more) more.open = true;
    await tap("Record Priya Shah aboard");
    await pass(60_000);
    expect(deckScreen()).toBe("receipt");
  });
});

describe("the last receipt, once the Deck moved on", () => {
  const last = () => document.querySelector("[data-deck-receipt]")?.textContent;

  it("stays above the next person with a short Undo that names whose record it is", async () => {
    open();
    await tap("Record Priya Shah aboard");
    await pass(RECEIPT_MS);
    expect(person()).toBe("Marcus Reed");
    expect(last()).toContain("Priya Shah");
    expect(screen.getByRole("button", { name: "Undo Priya Shah’s record" })).toHaveTextContent(
      /^Undo$/,
    );
  });

  it("goes while the crew looks for somebody or stands on that same person", async () => {
    open();
    await tap("Record Priya Shah aboard");
    await pass(RECEIPT_MS);
    await tap("Find a person");
    expect(last()).toBeUndefined();
    await tap("Priya Shah");
    expect(last()).toBeUndefined();
  });

  it("goes once the record is undone", async () => {
    const { t } = open();
    await tap("Record Priya Shah aboard");
    await tap("Undo Priya Shah’s record");
    expect(deckScreen()).toBe("person");
    await tap(t("manifest.deck.later"));
    expect(person()).toBe("Marcus Reed");
    expect(last()).toBeUndefined();
  });

  it("stays on the first screen after the last person", async () => {
    const current = view();
    current.manifest.divers.splice(1);
    current.crewWithKeys = [];
    open(recording(), current);
    await tap("Record Priya Shah aboard");
    await pass(RECEIPT_MS);
    expect(deckScreen()).toBe("home");
    expect(last()).toContain("Priya Shah");
  });
});

describe("finding a person", () => {
  it("opens on the whole list again after a search", async () => {
    open();
    await tap("Find a person");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Marcus" } });
    expect(screen.queryByRole("button", { name: "Priya Shah" })).toBeNull();
    await tap("Marcus Reed");
    await tap("Find a person");
    expect(screen.getByRole("button", { name: "Priya Shah" })).toBeVisible();
  });
});
