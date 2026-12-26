// @vitest-environment jsdom

import { instance } from "@/test/narrow";
import { offlineSyncRequest } from "@/test/offline-sync-request";
import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendOfflineRollCall,
  loadOfflineManifest,
  saveOfflineManifest,
  settleOfflineRollCall,
} from "@/features/boarding/offline";
import { payload } from "@/features/boarding/offline/store.test-support";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { openPastTheHold } from "@/test/deck-hold";
import "@/test/client-navigation";
import { loadLiveDeckWords } from "@/test/live-deck-words";
import { callArgs } from "@/test/mock-calls";
import { withRefreshedSyncFrame } from "@/test/offline-sync-frame";
import { withSavedMark } from "@/test/saved-roll-call-evidence";
import { LiveDeck } from "./LiveDeck";
import type { RollCallAction, RollCallResult } from "./roll-call-answer";

vi.mock("@/lib/boarding/background-flush", () => ({ requestBackgroundFlush: vi.fn() }));

const t = offlineManifestTranslator("en-US");
const tripId = payload.manifests[0].trip.id;
const nora = payload.manifests[0].divers[0].bookingId;
const sal = payload.manifests[0].crew[0].id;
const stillBlocked = t.markup("manifest.tapRefused.stillBlocked", { tripLink: (words) => words });

beforeAll(loadLiveDeckWords);
beforeEach(async () => {
  await saveOfflineManifest(payload);
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("diveday-offline-manifests");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
});

const refused = (reason: "not_ready" | "boat_full" | "superseded" | "error") =>
  vi.fn<RollCallAction>(async () => ({ ok: false, reason }));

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

const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

function openPerson(name: string) {
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

function openNora() {
  openPastTheHold(() => {
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.start") }));
  });
}

describe("the live Deck", () => {
  it("says Sent once DiveDay has the tap", async () => {
    const action = vi.fn<RollCallAction>(async () => ({
      ok: true,
      eventId: "server-1",
      status: "boarded",
    }));
    const crewRollCall = refused("error");
    render(live(action, { actions: { rollCall: action, crewRollCall } }));
    openNora();
    await click("Record Nora Quinn aboard");
    expect(await screen.findByText(t("manifest.deck.sentReceipt"))).toBeVisible();
    expect(crewRollCall).not.toHaveBeenCalled();
    expect(callArgs(action)[1].get("bookingId")).toBe(nora);
    expect(screen.queryByText(t("manifest.deck.pendingReceipt"))).toBeNull();
  });

  it("says On this phone with no signal, and keeps saying it on the person", async () => {
    render(
      live(
        vi.fn(async () => {
          throw new Error("Failed to fetch");
        }),
      ),
    );
    openNora();
    await click("Record Nora Quinn aboard");
    expect(await screen.findByText(t("manifest.deck.pendingReceipt"))).toBeVisible();
    await click(t("manifest.deck.find"));
    openPerson("Nora Quinn");
    await waitFor(() =>
      expect(document.querySelector("#deck-flow")).toHaveTextContent(
        t("manifest.deck.pendingReceipt"),
      ),
    );
    expect((await loadOfflineManifest(tripId))?.events).toHaveLength(1);
  });

  it("never draws a tap as standing while DiveDay is still answering", async () => {
    let answer: (value: RollCallResult) => void = () => {};
    const action: RollCallAction = () => new Promise((resolve) => (answer = resolve));
    render(live(action));
    expect(screen.getByText("0 of 2 people accounted for")).toBeVisible();
    openNora();
    await click("Record Nora Quinn aboard");
    await waitFor(async () =>
      expect((await loadOfflineManifest(tripId))?.events).toMatchObject([
        { syncStatus: "pending" },
      ]),
    );
    expect(screen.getByText("0 of 2 people accounted for")).toBeVisible();
    expect(screen.getByRole("button", { name: t("words.busy.saving") })).toBeDisabled();
    expect(screen.queryByRole("button", { name: t("manifest.deck.next") })).toBeNull();
    await act(async () => answer({ ok: true, eventId: "server-1", status: "boarded" }));
    expect(await screen.findByText("1 of 2 people accounted for")).toBeVisible();
  });

  it.each([
    ["not_ready", stillBlocked],
    ["boat_full", t("manifest.tapRefused.boatFull")],
    ["superseded", t("manifest.tapRefused.superseded")],
    ["error", t("manifest.tapRefused.error")],
  ] as const)("stays on the person and says why on a %s refusal", async (reason, words) => {
    render(live(refused(reason)));
    openNora();
    await click("Record Nora Quinn aboard");
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.getByRole("heading", { name: "Nora Quinn" })).toBeVisible();
    expect(screen.queryByRole("button", { name: t("manifest.deck.next") })).toBeNull();
    expect((await loadOfflineManifest(tripId))?.events).toEqual([]);
  });

  it("counts a tap DiveDay has until the page reads it back", async () => {
    const saved = await appendOfflineRollCall(tripId, {
      bookingId: nora,
      checkpoint: "departure",
      status: "boarded",
    });
    const [event] = saved.events;
    await settleOfflineRollCall(tripId, event?.clientEventId ?? "", { ok: true });
    render(live(refused("error")));
    expect(await screen.findByText("1 of 2 people accounted for")).toBeVisible();
  });

  it("still counts a waiting tap when the page is opened again", async () => {
    await appendOfflineRollCall(tripId, {
      bookingId: nora,
      checkpoint: "departure",
      status: "boarded",
    });
    render(live(refused("error")));
    expect(await screen.findByText("1 of 2 people accounted for")).toBeVisible();
    expect(screen.getByText(t("manifest.deck.otherPhonesLater"))).toBeVisible();
  });

  it("sends a crew member's tap to the crew's own record", async () => {
    const settled = vi.fn();
    const hear = (event: Event) => settled(instance(event, CustomEvent).detail);
    window.addEventListener("diveday:mutation-settled", hear);
    const rollCall = refused("error");
    const crewRollCall = refused("error");
    try {
      const context = {
        meetingDay: 2,
        observedEvidenceIds: [],
        conflict: false,
        orderingUnknown: false,
        unknownMeetingDay: false,
        evidence: [],
      };
      render(live(rollCall, { actions: { rollCall, crewRollCall }, contexts: { [sal]: context } }));
      await click(t("manifest.deck.find"));
      openPerson("Sal Moretti");
      await click("Record Sal Moretti aboard");
      await waitFor(() => expect(settled).toHaveBeenCalled());
    } finally {
      window.removeEventListener("diveday:mutation-settled", hear);
    }
    expect(callArgs(crewRollCall)[1].get("personId")).toBe(sal);
    expect(callArgs(crewRollCall)[1].get("meetingDay")).toBe("2");
    expect(callArgs(crewRollCall)[1].get("bookingId")).toBeNull();
    expect(rollCall).not.toHaveBeenCalled();
    expect(callArgs(settled)[0].action).toBe("roll-call-crew");
  });

  it("asks for attention only when something needs it", () => {
    const { unmount } = render(live(refused("error")));
    expect(screen.queryByRole("button", { name: t("manifest.deck.attention") })).toBeNull();
    unmount();
    render(live(refused("error"), { attention: <p>One diver to look at</p> }));
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.attention") }));
    expect(screen.getByText("One diver to look at")).toBeVisible();
  });

  it("links a still-blocked refusal to that diver's own place on the Trip page", async () => {
    const [manifest] = payload.manifests;
    const [diver] = manifest.divers;
    const buddy = { ...diver, bookingId: crypto.randomUUID(), fullName: "Omar Haddad" };
    const withBuddy: typeof payload = {
      ...payload,
      manifests: [{ ...manifest, divers: [diver, buddy] }],
    };
    render(live(refused("not_ready"), { payload: withBuddy }));
    openNora();
    await click("Record Nora Quinn aboard");
    const alert = await screen.findByRole("alert");
    expect(alert.querySelector("a")).toHaveAttribute(
      "href",
      `/shop/${payload.shop.slug}/trips/${tripId}#booking-${nora}`,
    );
  });

  it("takes no counts on a closed departure", () => {
    const action = refused("error");
    render(live(action, { live: { closed: true, people: {} } }));
    openNora();
    expect(screen.getByText(t("manifest.deck.notCounted"))).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: t("manifest.deck.exception") }));
    expect(screen.queryByRole("button", { name: /^(Record|Mark|Undo)/ })).toBeNull();
  });

  it("says the other phones are behind only while a tap waits here", async () => {
    render(
      live(
        vi.fn(async () => {
          throw new Error("Failed to fetch");
        }),
      ),
    );
    openNora();
    expect(screen.queryByText(t("manifest.deck.otherPhonesLater"))).toBeNull();
    await click("Record Nora Quinn aboard");
    expect(await screen.findByText(t("manifest.deck.otherPhonesLater"))).toBeVisible();
    expect(screen.queryByText(/Changes since then aren’t shown/)).toBeNull();
  });

  it("raises an alert when DiveDay refuses a tap the crew already moved on from", async () => {
    let answer: (value: RollCallResult) => void = () => {};
    const asked = vi.fn();
    render(
      live(() => {
        asked();
        return new Promise((resolve) => (answer = resolve));
      }),
    );
    openNora();
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Record Nora Quinn aboard" }));
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      await act(async () => vi.advanceTimersByTime(6_000));
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByRole("alert")).toBeNull();
    vibrate.mockClear();
    await act(async () => answer({ ok: false, reason: "boat_full" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t("manifest.tapRefused.boatFull"));
    expect(vibrate.mock.calls).toEqual([[[40, 40, 40]]]);
    Reflect.deleteProperty(navigator, "vibrate");
  });

  it("tells the page how long the tap took", async () => {
    const settled = vi.fn();
    const hear = (event: Event) => settled(instance(event, CustomEvent).detail);
    window.addEventListener("diveday:mutation-settled", hear);
    try {
      render(live(refused("error")));
      openNora();
      const before = performance.now();
      await click("Record Nora Quinn aboard");
      await waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
      const [{ action, durationMs }] = callArgs(settled);
      expect(action).toBe("roll-call-diver");
      expect(durationMs).toBeGreaterThan(0);
      expect(durationMs).toBeLessThanOrEqual(performance.now() - before);
    } finally {
      window.removeEventListener("diveday:mutation-settled", hear);
    }
  });

  describe("a note typed after a dive", () => {
    const NOTE = "Last seen at the mooring line";

    async function typeNote(action: RollCallAction, note = NOTE) {
      const page = structuredClone(payload);
      page.manifests[0].checkpoint = "after_dive_1";
      render(live(action, { payload: page, checkpoint: "after_dive_1" }));
      openNora();
      await click(t("manifest.deck.exception"));
      fireEvent.change(screen.getByLabelText(t("manifest.rollCallNoteLabel")), {
        target: { value: note },
      });
    }

    it("goes with the mark once, and is not left to go with the next one", async () => {
      const action = vi.fn<RollCallAction>(async () => ({
        ok: true,
        eventId: "server-1",
        status: "not_boarded",
      }));
      await typeNote(action);
      await click(t("shared.offlineManifest.single.markNotBackAboard"));
      await waitFor(() => expect(action).toHaveBeenCalled());
      expect(callArgs(action)[1].get("note")).toBe(NOTE);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: t("manifest.deck.find") })).toBeEnabled(),
      );
      await click(t("manifest.deck.find"));
      openPerson("Nora Quinn");
      if (!screen.queryByLabelText(t("manifest.rollCallNoteLabel")))
        await click(t("manifest.deck.exception"));
      expect(screen.getByLabelText(t("manifest.rollCallNoteLabel"))).toHaveValue("");
    });

    it("sends no note when only spaces were typed", async () => {
      const action = refused("error");
      await typeNote(action, "   ");
      await click(t("shared.offlineManifest.single.markNotBackAboard"));
      await waitFor(() => expect(action).toHaveBeenCalled());
      expect(callArgs(action)[1].get("note")).toBeFalsy();
    });

    it("never goes with an aboard, which takes no note", async () => {
      const action = refused("error");
      await typeNote(action);
      await click("Record Nora Quinn aboard");
      await waitFor(() => expect(action).toHaveBeenCalled());
      expect(callArgs(action)[1].get("note")).toBeFalsy();
    });

    it("holds its button while the mark is on its way, and frees it after a refusal", async () => {
      let answer: (value: RollCallResult) => void = () => {};
      const action = vi.fn<RollCallAction>(() => new Promise((resolve) => (answer = resolve)));
      await typeNote(action);
      const mark = screen.getByRole("button", {
        name: t("shared.offlineManifest.single.markNotBackAboard"),
      });
      await act(async () => fireEvent.click(mark));
      await waitFor(() => expect(action).toHaveBeenCalled());
      expect(mark).toBeDisabled();
      expect(mark).toHaveTextContent(t("words.busy.saving"));
      await act(async () => answer({ ok: false, reason: "error" }));
      await waitFor(() => expect(mark).toBeEnabled());
    });

    it("stays typed when the mark is refused", async () => {
      await typeNote(refused("error"));
      await click(t("shared.offlineManifest.single.markNotBackAboard"));
      expect(await screen.findByRole("alert")).toBeVisible();
      expect(screen.getByLabelText(t("manifest.rollCallNoteLabel"))).toHaveValue(NOTE);
    });
  });

  it("offers any phone the undo of a mark the server holds", async () => {
    const action = vi.fn<RollCallAction>(async () => ({
      ok: true,
      eventId: "server-2",
      status: "cleared",
    }));
    const page = structuredClone(payload);
    page.manifests[0].divers[0].rollCall = {
      state: "boarded",
      occurredAt: "2026-08-01T12:20:00.000Z",
      recordedByName: "Sal Moretti",
    };
    withSavedMark(page.manifests[0].divers[0]);
    render(
      live(action, {
        payload: page,
        live: { closed: false, people: { [nora]: { eventId: "server-1" } } },
      }),
    );
    await click(t("manifest.deck.find"));
    openPerson("Nora Quinn");
    await click(t("manifest.deck.exception"));
    await click(t("manifest.boardedCheckAriaLabel"));
    await waitFor(() => expect(action).toHaveBeenCalled());
    expect(callArgs(action)[1].get("retractsEventId")).toBe("server-1");
    expect(callArgs(action)[1].get("status")).toBe("cleared");
  });

  it("sends the mark the crew just saw when they undo it", async () => {
    const action = vi.fn<RollCallAction>(async (_prev, form) => ({
      ok: true,
      eventId: "server-1",
      status: form.get("status") === "cleared" ? "cleared" : "boarded",
    }));
    render(
      live(action, {
        contexts: {
          [nora]: {
            meetingDay: 0,
            conflict: false,
            orderingUnknown: false,
            unknownMeetingDay: false,
            observedEvidenceIds: [],
            evidence: [],
          },
        },
      }),
    );
    openNora();
    await click("Record Nora Quinn aboard");
    await screen.findByText(t("manifest.deck.sentReceipt"));
    await click("Undo Nora Quinn’s record");
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    const [mark, undo] = action.mock.calls.map(([, form]) => form);
    const marked = mark.get("clientEventId");
    expect(undo.get("retractsClientEventId")).toBe(marked);
    expect(JSON.parse(String(undo.get("observedEvidenceIds")))).toEqual([`client:${marked}`]);
  });

  it("says why, not to recheck the connection, when a group's refusal names the blocker", async () => {
    await appendOfflineRollCall(tripId, {
      crewPersonId: payload.manifests[0].crew[0].id,
      checkpoint: "departure",
      status: "boarded",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const { events } = offlineSyncRequest(JSON.parse(String(init.body)));
        return Response.json(
          withRefreshedSyncFrame(
            payload,
            {
              results: events.map(({ clientEventId, bookingId }) => ({
                clientEventId,
                ...(bookingId
                  ? { status: "rejected" as const, reason: "not_ready" }
                  : { status: "applied" as const }),
              })),
            },
            { events },
          ),
        );
      }),
    );
    render(live(refused("error")));
    openNora();
    await click("Record Nora Quinn aboard");
    expect(await screen.findByRole("alert")).toHaveTextContent(stillBlocked);
  });
});
