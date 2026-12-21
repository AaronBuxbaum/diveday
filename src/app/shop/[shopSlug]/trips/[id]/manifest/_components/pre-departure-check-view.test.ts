import { describe, expect, it } from "vitest";
import type { ChecklistItem, PreDepartureCheckState } from "@/db/boarding/pre-departure-check";
import { t } from "./diver-roll-call-test-fixtures";
import { preDepartureCheckView } from "./pre-departure-check-view";

const RADIO: ChecklistItem = { id: "radio", label: "Radio check", sortOrder: 0 };
const OXYGEN: ChecklistItem = { id: "o2", label: "Oxygen kit", sortOrder: 1 };
const RADIO_CHECKED: PreDepartureCheckState = {
  checklistItemId: "radio",
  state: "checked",
  occurredAt: new Date("2026-09-11T11:40:00.000Z"),
  recordedByName: "Keiko Tanaka",
  note: null,
};

describe("preDepartureCheckView", () => {
  it("says who checked what, keeps a sentence for paper, and counts the checked", () => {
    const view = preDepartureCheckView({
      checklistItems: [RADIO, OXYGEN],
      checklistChecks: new Map([["radio", RADIO_CHECKED]]),
      locale: "en-US",
      timeZone: "America/New_York",
      t,
    });
    expect(view.items[0]?.checkedByLine).toContain("Keiko Tanaka");
    expect(view.items[1]?.checkedByLine).toBeUndefined();
    expect(view.items[1]?.printLine).toBe(
      t("trips.preDepartureCheck.printLineNotChecked", { label: "Oxygen kit" }),
    );
    expect(view.copy.summary).toBe(t("trips.preDepartureCheck.summary", { checked: 1, total: 2 }));
  });

  it("hands an earlier crew's snag on above the list and keeps this crew's under its line", () => {
    const snag = (id: string, notedHere: boolean, checklistItemId: string) => ({
      id,
      checklistItemId,
      itemLabel: checklistItemId === "radio" ? "Radio check" : "Oxygen kit",
      note: notedHere ? "Spare cylinder low" : "VHF crackles on 16",
      notedByName: "Sal Moretti",
      notedAt: new Date("2026-09-11T09:16:00.000Z"),
      notedHere,
      stillThere: null,
    });
    const snagActions = { note: async () => null, answer: async () => null };
    const view = preDepartureCheckView({
      checklistItems: [RADIO, OXYGEN],
      checklistChecks: new Map(),
      snags: [snag("a", false, "radio"), snag("b", true, "o2")],
      snagActions,
      locale: "en-US",
      timeZone: "America/New_York",
      t,
    });
    expect(view.carried.map((carried) => carried.line)).toEqual([
      t("trips.preDepartureCheck.snagLine", { item: "Radio check", note: "VHF crackles on 16" }),
    ]);
    expect(view.carried[0]?.notedBy).toContain("Sal Moretti");
    expect(view.items[0]?.snags).toEqual([]);
    expect(view.items[1]?.snags.map((here) => here.note)).toEqual(["Spare cylinder low"]);
    expect(view.snagActions).toBe(snagActions);
  });

  it("keeps this crew's own open snag on the folded summary line", () => {
    const base = {
      checklistItems: [RADIO],
      checklistChecks: new Map([["radio", RADIO_CHECKED]]),
      locale: "en-US",
      timeZone: "America/New_York",
      t,
    };
    const snag = (id: string, notedHere: boolean) => ({
      id,
      checklistItemId: "radio",
      itemLabel: "Radio check",
      note: "VHF crackles on 16",
      notedByName: "Sal Moretti",
      notedAt: new Date("2026-09-11T09:16:00.000Z"),
      notedHere,
      stillThere: null,
    });
    expect(preDepartureCheckView({ ...base, snags: [snag("s1", true)] }).copy.summary).toBe(
      "Before you leave the dock: 1 of 1 checked\u00a0· 1 open snag",
    );
    // A carried snag stands outside the fold, so the summary need not repeat it.
    expect(preDepartureCheckView({ ...base, snags: [snag("s2", false)] }).copy.summary).toBe(
      "Before you leave the dock: 1 of 1 checked",
    );
  });
});
