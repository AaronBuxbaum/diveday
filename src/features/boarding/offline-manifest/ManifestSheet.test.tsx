// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offlineTripView } from "@/features/boarding/manifest-deck/trip-view";
import { staffTranslator } from "@/i18n/staff-messages";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import { instance } from "@/test/narrow";
import { withSavedEnvelope } from "@/test/saved-roll-call-evidence";
import { OfflineManifestSheet, SHEET_EXPIRY_CHECK_MS } from "./ManifestSheet";
import { controls, diver, savedCopy } from "./section-fixtures.test-support";
import { OfflineTripScreen } from "./TripScreen";

const staff = staffTranslator("en-US");

vi.mock("@/features/boarding/offline", () => ({
  offlineStoragePersistence: vi.fn().mockResolvedValue(undefined),
  getActiveOfflineShellVersion: vi.fn().mockResolvedValue(null),
}));

/** The clock every reader here asks, moved by a test to make a copy expire under an open sheet. */
const clock = vi.hoisted(() => ({ now: new Date("2026-08-01T12:30:00.000Z") }));
vi.mock("@/lib/time/clock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/time/clock")>()),
  nowDate: () => new Date(clock.now),
  nowMs: () => clock.now.getTime(),
}));

/**
 * **The saved copy's paper**. The sheet a crew boards from when
 * a phone is the only copy, so every case asks what reaches paper: every
 * person aboard, how old the list is, nothing a pen could mistake for a box,
 * and never the words a medical alert or a held seat keeps off a printed page.
 */

const OPENED_AT = new Date("2026-08-01T12:30:00.000Z");

beforeEach(() => {
  clock.now = OPENED_AT;
  vi.spyOn(window, "print").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const ALERT_WORDS = "Type 1 diabetic, insulin pump; glucose gel in the blue bag";

function copyWith(mutate: (copy: OfflineManifestEnvelope) => void): OfflineManifestEnvelope {
  const copy = savedCopy();
  mutate(copy);
  return copy;
}

function rosterOf(copy: OfflineManifestEnvelope) {
  const manifest = copy.snapshot.manifests[0];
  if (!manifest) throw new Error("the fixture carries a manifest");
  return manifest;
}

function renderSheet(
  copy: OfflineManifestEnvelope = savedCopy(),
  checkpoint: "departure" | "after_dive_1" = "departure",
) {
  const view = offlineTripView(withSavedEnvelope(copy), checkpoint);
  if (!view) throw new Error("the fixture carries a manifest");
  const onBack = vi.fn();
  render(
    <OfflineManifestSheet
      view={view}
      controls={controls()}
      origin="https://app.diveday.test"
      onBack={onBack}
    />,
  );
  const sheet = document.querySelector(".paper-sheet");
  if (!(sheet instanceof HTMLElement)) throw new Error("no sheet rendered");
  return { sheet, onBack };
}

describe("OfflineManifestSheet", () => {
  it("prints every person on the saved roster, in roster order, numbered", () => {
    const copy = copyWith((c) => {
      rosterOf(c).divers.push(diver("b-ana", "Ana Ruiz"));
    });
    const { sheet } = renderSheet(copy);
    const rows = [...sheet.querySelectorAll("[data-sheet-row]")].map((row) =>
      row.getAttribute("data-sheet-row"),
    );
    expect(rows).toEqual(["b-priya", "b-marcus", "b-ana"]);
    expect(within(sheet).getByText("Ana Ruiz").parentElement?.textContent).toContain("03");
    // And the crew, by name: a head count is both halves.
    expect(within(sheet).getByText("Dana Divemaster")).toBeTruthy();
  });

  it("says how old the list is, with its zone, above the first name", () => {
    const { sheet } = renderSheet();
    const text = sheet.textContent ?? "";
    expect(text).toMatch(/Saved .*EDT/);
    expect(text.indexOf("Saved")).toBeLessThan(text.indexOf("Priya Shah"));
    // The fold line: when this paper came out of the printer, zone named.
    expect(sheet.querySelector(".paper-sheet-fold")?.textContent).toMatch(/Printed .*8:30.*EDT/);
    // And when it stops being a boarding source, zone named.
    expect(sheet.querySelector("[data-sheet-expires]")?.textContent).toMatch(
      /Not a boarding source after .*EST/,
    );
  });

  it("carries no control anyone could try to fill in", () => {
    const { sheet } = renderSheet();
    expect(
      sheet.querySelectorAll("button, input, select, textarea, a, details, summary"),
    ).toHaveLength(0);
  });

  it("keeps the blocked diver blocked on paper, in the row's own words", () => {
    const copy = copyWith((c) => {
      const marcus = rosterOf(c).divers[1];
      if (!marcus) throw new Error("fixture");
      marcus.readiness = {
        status: "blocked",
        blockers: [{ code: "waiver_not_sent", text: "Waiver has not been sent" }],
      };
    });
    const { sheet } = renderSheet(copy);
    const row = sheet.querySelector('[data-sheet-row="b-marcus"]');
    expect(row?.textContent).toContain("Waiver has not been sent");
  });

  it("never prints a medical alert's words, even when this phone holds them", () => {
    const copy = copyWith((c) => {
      const priya = rosterOf(c).divers[0];
      if (!priya) throw new Error("fixture");
      priya.medicalAlert = { text: ALERT_WORDS };
      c.medicalAlertsSavedBy = {
        personId: "p-owner",
        name: "Olive Owner",
        savedAt: "2026-08-01T11:00:00.000Z",
      };
    });
    const { sheet } = renderSheet(copy);
    expect(sheet.textContent).not.toContain("insulin");
    expect(sheet.textContent).not.toContain("Olive Owner");
    // The row says an alert exists, and the sheet says where to read it.
    expect(sheet.querySelector('[data-sheet-row="b-priya"]')?.textContent).toContain(
      "Medical alert",
    );
    expect(sheet.textContent).toContain("this sheet leaves off");
  });

  it("prints a held seat's reason and desk contact, never the matched person's particulars", () => {
    const copy = copyWith((c) => {
      const priya = rosterOf(c).divers[0];
      if (!priya) throw new Error("fixture");
      priya.identityWithheld = true;
      priya.emergencyContactName = "Ravi Shah";
      priya.emergencyContactPhone = "+1 305 555 0101";
      priya.medicalAlert = { text: ALERT_WORDS };
      priya.heldEmergencyContact = { name: "Front desk", phone: "+1 305 555 0199" };
    });
    const { sheet } = renderSheet(copy);
    const row = sheet.querySelector('[data-sheet-row="b-priya"]');
    expect(row?.textContent).not.toContain("Ravi Shah");
    expect(row?.textContent).not.toContain("0101");
    expect(row?.textContent).not.toContain("Medical alert");
    expect(row?.textContent).toContain("+1 305 555 0199");
    // No alert line for a row that cannot say it has one.
    expect(sheet.textContent).not.toContain("this sheet leaves off");
  });

  it("prints the emergency reference the copy saved", () => {
    const copy = copyWith((c) => {
      c.snapshot.shop.emergencyReference = {
        lines: [{ label: "Chamber", phone: "+1 305 555 0142" }],
        vessel: "",
        shoreContact: "",
        plan: "",
      };
    });
    const { sheet } = renderSheet(copy);
    expect(sheet.textContent).toContain("+1 305 555 0142");
  });

  it("restates every fact the screen tucks behind Contact & gear, nitrox and riding-only first", () => {
    const copy = copyWith((c) => {
      const [priya, marcus] = rosterOf(c).divers;
      if (!priya || !marcus) throw new Error("fixture");
      priya.nitroxRequested = true;
      priya.dietaryNote = "No shellfish";
      marcus.participantType = "rider";
      marcus.medicalWarnings = { ridingNotClearedOn: "2026-07-30", referredOn: "2026-07-29" };
    });
    const { sheet } = renderSheet(copy);
    const priya = sheet.querySelector('[data-sheet-row="b-priya"]')?.textContent ?? "";
    expect(priya).toContain("Nitrox requested");
    expect(priya).toContain("Rental fit");
    expect(priya).toContain("No shellfish");
    const marcus = sheet.querySelector('[data-sheet-row="b-marcus"]')?.textContent ?? "";
    expect(marcus).toMatch(/not clear this person on Jul\s30/);
    expect(marcus).toMatch(/Referred to a physician on Jul\s29/);
  });

  it("keeps the riding-only sentence on paper after a dive, when a hold takes the status slot", () => {
    const copy = copyWith((c) => {
      const manifest = rosterOf(c);
      const marcus = manifest.divers[1];
      if (!marcus) throw new Error("fixture");
      marcus.participantType = "rider";
      marcus.medicalWarnings = { ridingNotClearedOn: "2026-07-30" };
      marcus.readiness = {
        status: "blocked",
        blockers: [{ code: "medical_review", text: "Medical review open" }],
      };
      marcus.rollCall = {
        state: "boarded",
        occurredAt: "2026-08-01T12:10:00.000Z",
        recordedByName: "Sal",
      };
      c.snapshot.manifests.push({ ...manifest, checkpoint: "after_dive_1" });
    });
    const view = offlineTripView(withSavedEnvelope(copy), "after_dive_1");
    if (!view) throw new Error("fixture");
    render(
      <OfflineManifestSheet
        view={view}
        controls={controls()}
        origin="https://dive.day"
        onBack={() => {}}
      />,
    );
    const row = document.querySelector('[data-sheet-row="b-marcus"]')?.textContent ?? "";
    expect(row).toMatch(/not clear this person on Jul\s30/);
  });

  it("prints a held seat's gear and medical lines as nothing at all", () => {
    const copy = copyWith((c) => {
      const priya = rosterOf(c).divers[0];
      if (!priya) throw new Error("fixture");
      priya.identityWithheld = true;
      priya.nitroxRequested = true;
      priya.dietaryNote = "No shellfish";
      priya.medicalWarnings = { referredOn: "2026-07-29" };
    });
    const { sheet } = renderSheet(copy);
    const row = sheet.querySelector('[data-sheet-row="b-priya"]')?.textContent ?? "";
    expect(row).not.toContain("Nitrox");
    expect(row).not.toContain("No shellfish");
    expect(row).not.toContain("physician");
  });

  it("prints persons on board, the over-capacity line, and the boat's safety notices", () => {
    const copy = copyWith((c) => {
      const manifest = rosterOf(c);
      manifest.trip.certifiedTotalPersons = 1;
      manifest.divers.forEach((d) => {
        d.rollCall = {
          state: "boarded",
          occurredAt: "2026-08-01T12:10:00.000Z",
          recordedByName: "Sal",
        };
      });
      c.snapshot.boatSafety = {
        heading: "Boat papers and safety kit",
        lines: [{ text: "Flares expired on Jul 1", tone: "danger" }],
      };
    });
    const { sheet } = renderSheet(copy);
    expect(sheet.querySelector("[data-sheet-souls]")?.textContent).toBe(
      "Passengers 2 · Crew 1 · Souls on board 3",
    );
    expect(sheet.querySelector("[data-sheet-over-capacity]")).not.toBeNull();
    expect(sheet.textContent).toContain("Flares expired on Jul 1");
  });

  it("gives every person a box to tick at every checkpoint the copy carries", () => {
    const copy = copyWith((c) => {
      const manifest = rosterOf(c);
      c.snapshot.manifests.push({ ...manifest, checkpoint: "after_dive_1" });
    });
    const { sheet } = renderSheet(copy);
    const people = sheet.querySelectorAll("[data-sheet-row], [data-sheet-crew] > li");
    expect(people).toHaveLength(3);
    for (const person of people) {
      const boxes = person.querySelector("[data-sheet-boxes]")?.textContent ?? "";
      expect(boxes).toContain("Before departure");
      expect(boxes).toMatch(/dive 1/i);
    }
  });

  it("drops back to the screen when the copy expires under an open sheet, on a timer", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { onBack } = renderSheet(
      copyWith((c) => {
        c.snapshot.expiresAt = "2026-08-01T12:31:00.000Z";
      }),
    );
    clock.now = new Date("2026-08-01T12:32:00.000Z");
    act(() => {
      vi.advanceTimersByTime(14_999);
    });
    expect(onBack).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onBack).toHaveBeenCalled();
  });

  it("refuses the sheet's own Print once the copy has expired", () => {
    const { onBack } = renderSheet(
      copyWith((c) => {
        c.snapshot.expiresAt = "2026-08-01T12:31:00.000Z";
      }),
    );
    clock.now = new Date("2026-08-01T12:32:00.000Z");
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(window.print).not.toHaveBeenCalled();
    expect(onBack).toHaveBeenCalled();
  });

  it("leaves the sheet at the browser's own print once the copy has expired", () => {
    const { onBack } = renderSheet(
      copyWith((c) => {
        c.snapshot.expiresAt = "2026-08-01T12:31:00.000Z";
      }),
    );
    clock.now = new Date("2026-08-01T12:32:00.000Z");
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
    });
    expect(onBack).toHaveBeenCalled();
  });

  it("stamps the fold with the time it printed, not the time the door was pressed", () => {
    const { sheet } = renderSheet();
    clock.now = new Date("2026-08-01T15:05:00.000Z");
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
    });
    expect(sheet.querySelector(".paper-sheet-fold")?.textContent).toMatch(/Printed .*11:05.*EDT/);
  });

  it("goes back to the roll call from its own door, which is off the sheet", () => {
    const { sheet, onBack } = renderSheet();
    const back = screen.getByRole("button", { name: staff("shared.offlineManifest.sheet.back") });
    expect(sheet.contains(back)).toBe(false);
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe("what each row puts on paper", () => {
  function rowText(
    copy: OfflineManifestEnvelope,
    bookingId = "b-priya",
    checkpoint: "departure" | "after_dive_1" = "departure",
  ) {
    renderSheet(copy, checkpoint);
    return document.querySelector(`[data-sheet-row="${bookingId}"]`);
  }

  it("numbers each row with two digits", () => {
    const { sheet } = renderSheet();
    expect(within(sheet).getByText("01")).toBeTruthy();
    expect(within(sheet).getByText("02")).toBeTruthy();
  });

  it("marks a blocked or missing row critical and leaves a ready one plain", () => {
    const blocked = copyWith((c) => {
      rosterOf(c).divers[1].readiness = {
        status: "blocked",
        blockers: [{ code: "waiver_not_sent", text: "Waiver has not been sent" }],
      };
    });
    renderSheet(blocked);
    const inked = (row: string) =>
      document.querySelector(`[data-sheet-row="${row}"] .font-semibold.text-danger`) !== null;
    expect([inked("b-marcus"), inked("b-priya")]).toEqual([true, false]);
    expect(
      document.querySelector('[data-sheet-row="b-marcus"]')?.hasAttribute("data-print-critical"),
    ).toBe(true);
    expect(
      document.querySelector('[data-sheet-row="b-priya"]')?.hasAttribute("data-print-critical"),
    ).toBe(false);
    cleanup();
    const missing = copyWith((c) => {
      const manifest = rosterOf(c);
      manifest.checkpoint = "after_dive_1";
      manifest.divers[0].rollCall = {
        state: "not_boarded",
        occurredAt: "2026-08-01T15:00:00.000Z",
        recordedByName: "Sal",
      };
      manifest.divers[1].rollCall = {
        state: "boarded",
        occurredAt: "2026-08-01T15:00:00.000Z",
        recordedByName: "Sal",
      };
    });
    renderSheet(missing, "after_dive_1");
    expect(
      document.querySelector('[data-sheet-row="b-priya"]')?.hasAttribute("data-print-critical"),
    ).toBe(true);
    expect(
      document.querySelector('[data-sheet-row="b-marcus"]')?.hasAttribute("data-print-critical"),
    ).toBe(false);
  });

  it("prints a diver's safety advisory, the crew's note and the buddy team", () => {
    const row = rowText(
      copyWith((c) => {
        const priya = rosterOf(c).divers[0];
        priya.safetyAdvisoryText = "Stay above 18 m";
        priya.buddyTeamNames = ["Marcus Reed"];
        rosterOf(c).checkpoint = "after_dive_1";
        priya.rollCall = {
          state: "not_boarded",
          occurredAt: "2026-08-01T15:00:00.000Z",
          recordedByName: "Sal",
          note: "Last seen at the mooring line",
        };
      }),
      "b-priya",
      "after_dive_1",
    );
    expect(row?.textContent).toContain("Stay above 18 m");
    expect(row?.textContent).toContain("Last seen at the mooring line");
    expect(row?.textContent).toMatch(/Buddy team: Marcus\sReed/);
  });

  it("prints no buddy line for an empty team", () => {
    const row = rowText(
      copyWith((c) => {
        rosterOf(c).divers[0].buddyTeamNames = [];
      }),
    );
    expect(row?.textContent).not.toMatch(/buddy|with/i);
  });

  it("prints no safety advisory for a held seat", () => {
    const row = rowText(
      copyWith((c) => {
        const priya = rosterOf(c).divers[0];
        priya.identityWithheld = true;
        priya.safetyAdvisoryText = "Stay above 18 m";
      }),
    );
    expect(row?.textContent).not.toContain("Stay above 18 m");
  });

  it("prints an ordinary diver's emergency contact, not the held-seat words", () => {
    const row = rowText(
      copyWith((c) => {
        const priya = rosterOf(c).divers[0];
        priya.emergencyContactName = "Ravi Shah";
        priya.emergencyContactPhone = "+1 305 555 0101";
      }),
    );
    expect(row?.textContent).toContain("Emergency contact: Ravi Shah · +1 305 555 0101");
    expect(row?.textContent).not.toContain(controls().t("manifest.identityWithheldDetails"));
  });

  it.each([
    ["a name alone", { emergencyContactName: "Ravi Shah" }],
    ["a phone alone", { emergencyContactPhone: "+1 305 555 0101" }],
  ])("prints an emergency contact with %s as not on file", (_, contact) => {
    const row = rowText(copyWith((c) => Object.assign(rosterOf(c).divers[0], contact)));
    expect(row?.textContent).toContain(
      `Emergency contact: ${controls().t("shared.offlineManifest.single.notOnFile")}`,
    );
  });

  it("orders the checkpoint boxes by the day, whatever order the copy saved them in", () => {
    const { sheet } = renderSheet(
      copyWith((c) => {
        const manifest = rosterOf(c);
        manifest.trip.plannedDives = 2;
        c.snapshot.manifests = [
          { ...structuredClone(manifest), checkpoint: "after_dive_2" },
          manifest,
          { ...structuredClone(manifest), checkpoint: "after_dive_1" },
        ];
      }),
    );
    const boxes = sheet.querySelector("[data-sheet-boxes]");
    const labels = [...(boxes?.children ?? [])].map((box) => box.textContent);
    expect(labels).toHaveLength(3);
    expect(labels[0]).toBe("Before departure");
    expect(labels[1]).toMatch(/1/);
    expect(labels[2]).toMatch(/2/);
  });

  it.each([
    ["offline", "shared.offlineManifest.single.copyCaveatOffline"],
    ["unanswered", "shared.offlineManifest.single.copyCaveatUnanswered"],
    ["online", "shared.offlineManifest.single.copyCaveatOnline"],
  ] as const)("asks for the %s head count above the roster", (copyCaveat, key) => {
    const view = offlineTripView(withSavedEnvelope(savedCopy()), "departure");
    if (!view) throw new Error("the fixture carries a manifest");
    const ctx = { ...controls(), copyCaveat };
    render(
      <OfflineManifestSheet
        view={view}
        controls={ctx}
        origin="https://dive.day"
        onBack={() => {}}
      />,
    );
    expect(
      screen.getByText(ctx.t(key, { when: view.savedAtZoned }).replace(/\s+/g, " ")),
    ).toBeTruthy();
  });
});

describe("the crew on paper", () => {
  it("says when no crew is assigned", () => {
    const { sheet } = renderSheet(copyWith((c) => (rosterOf(c).crew = [])));
    expect(sheet.querySelector("[data-sheet-crew]")).toBeNull();
    expect(sheet.textContent).toContain(
      controls().t("shared.offlineManifest.single.crewNoneAssigned"),
    );
  });

  it("leaves a crew member aboard plain and says a queued state still waits", () => {
    const copy = withSavedEnvelope(savedCopy());
    copy.events = [
      {
        clientEventId: "queued-dana",
        tripId: "trip-1",
        crewPersonId: "crew-dana",
        checkpoint: "departure",
        status: "boarded",
        occurredAt: "2026-08-01T12:20:00.000Z",
        snapshotId: "snap-trip-1",
        snapshotSavedAt: "2026-08-01T12:00:00.000Z",
        syncStatus: "pending",
      },
    ];
    const view = offlineTripView(copy, "departure");
    if (!view?.crewWithKeys[0].state?.pending) throw new Error("expected a queued crew state");
    render(
      <OfflineManifestSheet
        view={view}
        controls={controls()}
        origin="https://dive.day"
        onBack={() => {}}
      />,
    );
    const crew = document.querySelector("[data-sheet-crew] > li");
    expect(crew?.hasAttribute("data-print-critical")).toBe(false);
    expect(crew?.textContent).toContain(
      controls().t("shared.offlineManifest.single.statePendingSuffix"),
    );
  });

  it("prints no waiting word for a saved crew state", () => {
    renderSheet();
    const crew = document.querySelector("[data-sheet-crew] > li");
    expect(crew?.textContent).not.toContain(
      controls().t("shared.offlineManifest.single.statePendingSuffix"),
    );
  });
});

describe("printing the sheet", () => {
  it("opens the print dialog once the sheet is drawn", async () => {
    renderSheet();
    await waitFor(() => expect(window.print).toHaveBeenCalled());
  });

  it("prints from its own button while the copy holds", () => {
    const { onBack } = renderSheet();
    vi.mocked(window.print).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(window.print).toHaveBeenCalledOnce();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("stays open on the timer while the copy holds", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { onBack } = renderSheet();
    act(() => {
      vi.advanceTimersByTime(SHEET_EXPIRY_CHECK_MS * 2);
    });
    expect(onBack).not.toHaveBeenCalled();
  });

  it("stops watching the clock and the print once it is closed", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { onBack } = renderSheet(
      copyWith((c) => {
        c.snapshot.expiresAt = "2026-08-01T12:31:00.000Z";
      }),
    );
    cleanup();
    clock.now = new Date("2026-08-01T12:32:00.000Z");
    act(() => {
      vi.advanceTimersByTime(SHEET_EXPIRY_CHECK_MS);
      window.dispatchEvent(new Event("beforeprint"));
    });
    expect(onBack).not.toHaveBeenCalled();
  });
});

describe("OfflineTripScreen's paper door", () => {
  function renderScreen(copy: OfflineManifestEnvelope) {
    const view = offlineTripView(withSavedEnvelope(copy), "departure");
    if (!view) throw new Error("the fixture carries a manifest");
    render(
      <OfflineTripScreen
        view={view}
        controls={controls()}
        tripId="trip-1"
        foreignPendingChanges={false}
        noteLossMessage=""
        discardNotice={null}
        reconcile={async () => {}}
      />,
    );
  }

  it("swaps the screen for the sheet, so no roll-call control is on the printed page", () => {
    renderScreen(savedCopy());
    fireEvent.click(screen.getByText("More", { selector: "summary" }));
    fireEvent.click(
      screen.getByRole("button", { name: staff("shared.offlineManifest.sheet.door") }),
    );
    expect(document.querySelector(".paper-sheet")).not.toBeNull();
    expect(document.querySelector("[data-roll-call-surface]")).toBeNull();
  });

  it("offers no paper for an expired copy, which is not a boarding source", () => {
    renderScreen(
      copyWith((c) => {
        c.snapshot.expiresAt = "2000-01-01T00:00:00.000Z";
      }),
    );
    fireEvent.click(screen.getByText("More", { selector: "summary" }));
    expect(
      screen.queryByRole("button", { name: staff("shared.offlineManifest.sheet.door") }),
    ).toBeNull();
    // Ctrl+P on it prints one line, never the expired roster: the page holds
    // a print-only frame, so on paper it is that frame (`ScreenNotPrinted`).
    const onPaper = document.querySelector(".paper-sheet-frame[data-paper-print-only]");
    expect(onPaper?.textContent).toContain("has no paper manifest");
    expect(
      document.querySelector("[data-roll-call-surface]")?.closest(".paper-sheet-frame"),
    ).toBeNull();
  });

  it("never prints the screen: an opened panel stays off paper, which is the dated sheet's", () => {
    renderScreen(
      copyWith((c) => {
        const priya = rosterOf(c).divers[0];
        if (!priya) throw new Error("fixture");
        priya.medicalAlert = { text: ALERT_WORDS };
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: staff("manifest.deck.find") }));
    fireEvent.click(screen.getByRole("button", { name: "Priya Shah" }));
    fireEvent.click(screen.getByRole("button", { name: controls().t("manifest.deck.exception") }));
    const facts = screen.getByText(controls().t("manifest.diverFactsSummary"), { exact: true });
    fireEvent.click(instance(facts.closest("summary"), HTMLElement));
    const words = screen.getByText(ALERT_WORDS);
    expect(words).toBeVisible();
    // The page holds a print-only frame, so on paper it is that frame and
    // nothing of the screen: the words sit outside every sheet.
    expect(words.closest(".paper-sheet-frame")).toBeNull();
    // And paper says where the paper manifest is instead.
    const onPaper = document.querySelector(".paper-sheet-frame[data-paper-print-only]");
    expect(onPaper?.textContent).toContain("Print this saved copy");
  });

  it("outlines a crew member not back aboard and prints who recorded each state", () => {
    const copy = copyWith((c) => {
      const manifest = rosterOf(c);
      const priya = manifest.divers[0];
      const dana = manifest.crew[0];
      if (!priya || !dana) throw new Error("fixture");
      const boarded = { state: "boarded" as const, occurredAt: "2026-08-01T13:00:00.000Z" };
      priya.rollCall = { ...boarded, recordedByName: "Sal" };
      dana.rollCall = { ...boarded, recordedByName: "Sal" };
      const afterDive = structuredClone(manifest);
      afterDive.checkpoint = "after_dive_1";
      const afterPriya = afterDive.divers[0];
      const afterDana = afterDive.crew[0];
      if (!afterPriya || !afterDana) throw new Error("fixture");
      afterPriya.rollCall = {
        state: "boarded",
        occurredAt: "2026-08-01T15:00:00.000Z",
        recordedByName: "Sal",
      };
      afterDana.rollCall = {
        state: "not_boarded",
        occurredAt: "2026-08-01T15:05:00.000Z",
        recordedByName: "Sal",
      };
      c.snapshot.manifests.push(afterDive);
    });
    const view = offlineTripView(withSavedEnvelope(copy), "after_dive_1");
    if (!view) throw new Error("fixture");
    render(
      <OfflineManifestSheet
        view={view}
        controls={controls()}
        origin="https://dive.day"
        onBack={() => {}}
      />,
    );
    const crew = document.querySelector("[data-sheet-crew] > li");
    expect(crew?.hasAttribute("data-print-critical")).toBe(true);
    expect(crew?.textContent).toMatch(/by Sal/);
    expect(crew?.textContent).toMatch(/EDT/);
    const priyaRow = document.querySelector('[data-sheet-row="b-priya"]');
    expect(priyaRow?.hasAttribute("data-print-critical")).toBe(false);
    expect(priyaRow?.textContent).toMatch(/EDT by Sal/);
  });
});
