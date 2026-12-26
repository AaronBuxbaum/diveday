// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadOfflineManifest, saveOfflineManifest } from "@/features/boarding/offline";
import { payload } from "@/features/boarding/offline/store.test-support";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { openPastTheHold } from "@/test/deck-hold";
import "@/test/client-navigation";
import { loadLiveDeckWords } from "@/test/live-deck-words";
import { LiveDeck } from "./LiveDeck";
import type { RollCallAction, RollCallResult } from "./roll-call-answer";

vi.mock("@/lib/boarding/background-flush", () => ({ requestBackgroundFlush: vi.fn() }));

const t = offlineManifestTranslator("en-US");
const tripId = payload.manifests[0].trip.id;

beforeAll(loadLiveDeckWords);
beforeEach(async () => {
  await saveOfflineManifest(payload);
});
afterEach(async () => {
  cleanup();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("diveday-offline-manifests");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

function live(rollCall: RollCallAction, over: Partial<Parameters<typeof LiveDeck>[0]> = {}) {
  return (
    <LiveDeck
      payload={payload}
      readAt="2026-08-01T12:30:00.000Z"
      checkpoint="departure"
      locale="en-US"
      live={{ closed: false, people: {} }}
      contexts={{}}
      actions={{ rollCall, crewRollCall: rollCall }}
      page={{ checkpoint: "Before departure", status: null, homeNotice: null, exit: null }}
      details={null}
      {...over}
    />
  );
}

function openNora() {
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.start") }));
  });
}

async function refusedAfterMovingOn() {
  let answer: (value: RollCallResult) => void = () => {};
  const asked = vi.fn();
  render(
    live(() => {
      asked();
      return new Promise((resolve) => (answer = resolve));
    }),
  );
  openNora();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(screen.getByRole("button", { name: "Record Nora Quinn aboard" }));
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await act(async () => vi.advanceTimersByTime(6_000));
    await vi.waitFor(() =>
      expect(document.querySelector("#deck-flow")).toHaveAttribute("data-deck-screen", "receipt"),
    );
    await act(async () => vi.advanceTimersByTime(1_200));
  } finally {
    vi.useRealTimers();
  }
  expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Sal Moretti");
  await act(async () => answer({ ok: false, reason: "boat_full" }));
  await screen.findByRole("alert");
  await waitFor(async () => expect((await loadOfflineManifest(tripId))?.events).toEqual([]));
  await screen.findByText("0 of 2 people accounted for");
}

describe("a refusal that lands after the Deck moved on", () => {
  it("takes the refused diver's aboard receipt off the screen", async () => {
    await refusedAfterMovingOn();
    expect(document.querySelector("[data-deck-receipt]")?.textContent ?? "").not.toContain(
      t("manifest.deck.savedAboard"),
    );
  });

  it("names the refused diver, since somebody else is on the screen", async () => {
    await refusedAfterMovingOn();
    expect(screen.getByRole("alert")).toHaveTextContent("Nora Quinn");
  });

  it("names a refused crew member too", async () => {
    let answer: (value: RollCallResult) => void = () => {};
    const asked = vi.fn();
    render(
      live(() => {
        asked();
        return new Promise((resolve) => (answer = resolve));
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.find") }));
    openPastTheHold(() => {
      fireEvent.click(screen.getByRole("button", { name: "Sal Moretti" }));
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Record Sal Moretti aboard" }));
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      await act(async () => vi.advanceTimersByTime(6_000));
    } finally {
      vi.useRealTimers();
    }
    await act(async () => answer({ ok: false, reason: "error" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sal Moretti");
  });
});
