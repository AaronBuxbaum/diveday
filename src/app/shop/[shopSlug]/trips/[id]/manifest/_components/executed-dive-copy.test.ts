import { describe, expect, it } from "vitest";
import { aDiveSite, aTripDive } from "@/test/dive-briefing";
import { anExecutedDive } from "@/test/executed-dive";
import { t } from "./diver-roll-call-test-fixtures";
import { executedDiveLabels, executedDiveLogView, executedDiveSummary } from "./executed-dive-copy";

const recorded = {
  executed: anExecutedDive({
    diveNumber: 1,
    maxDepthMeters: 18,
    notRecorded: [],
    enteredAt: new Date("2026-09-11T12:05:00.000Z"),
    exitedAt: new Date("2026-09-11T12:47:00.000Z"),
  }),
  actualSite: { id: "site-reef", name: "Molasses Reef" },
};

describe("executedDiveSummary", () => {
  it("says a dive nobody recorded is not recorded yet", () => {
    expect(
      executedDiveSummary({
        diveLabel: "Dive 1",
        locale: "en-US",
        timeZone: "America/New_York",
        depthUnit: "meters",
        t,
      }),
    ).toBe(t("manifest.executedDive.summaryNotRecorded", { dive: "Dive 1" }));
  });

  it("joins the site, the depth in the shop's unit and the times", () => {
    const line = executedDiveSummary({
      diveLabel: "Dive 1",
      row: recorded,
      locale: "en-US",
      timeZone: "America/New_York",
      depthUnit: "feet",
      t,
    });
    expect(line).toContain("Molasses Reef");
    expect(line).toContain("ft");
    expect(line).toContain("8:05");
  });

  it("says a dive logged with no site was logged at a site not recorded", () => {
    const line = executedDiveSummary({
      diveLabel: "Dive 1",
      row: { ...recorded, actualSite: null },
      locale: "en-US",
      timeZone: "America/New_York",
      depthUnit: "feet",
      t,
    });
    expect(line.startsWith("Dive 1 — Site not recorded, ")).toBe(true);
  });
});

describe("executedDiveLogView", () => {
  it("hands the dive log its plan, its sites and its words", () => {
    const view = executedDiveLogView({
      plannedDives: [
        {
          dive: aTripDive({ diveNumber: 1, diveSiteId: "site-reef" }),
          diveSite: aDiveSite({ id: "site-reef", name: "Molasses Reef" }),
        },
      ],
      executedDives: [recorded],
      liveDiveSites: [aDiveSite({ id: "site-reef", name: "Molasses Reef" })],
      catalogSpecies: [],
      speciesBySite: {},
      locale: "en-US",
      timeZone: "America/New_York",
      depthUnit: "meters",
      t,
    });
    expect(view.planned).toHaveLength(1);
    expect(view.planned[0]?.diveLabel).toBe(t("manifest.executedDive.dive", { number: 1 }));
    expect(view.liveDiveSites).toEqual([{ id: "site-reef", name: "Molasses Reef" }]);
    expect(view.labels).toEqual(executedDiveLabels(t, "meters"));
  });

  it("offers every counted dive for logging, planned site or not", () => {
    const view = executedDiveLogView({
      plannedDives: [
        {
          dive: aTripDive({ diveNumber: 2, diveSiteId: "site-reef" }),
          diveSite: aDiveSite({ id: "site-reef", name: "Molasses Reef" }),
        },
      ],
      diveCount: 2,
      executedDives: [],
      liveDiveSites: [],
      catalogSpecies: [],
      speciesBySite: {},
      locale: "en-US",
      timeZone: "America/New_York",
      depthUnit: "meters",
      t,
    });
    expect(view.planned.map(({ diveNumber, diveSite }) => [diveNumber, diveSite?.name])).toEqual([
      [1, undefined],
      [2, "Molasses Reef"],
    ]);
  });
});
