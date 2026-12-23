import { expect, it } from "vitest";
import { type ExecutedDiveSite, executedDiveSiteReducer } from "./executed-dive-site";

const elsewhere: ExecutedDiveSite = {
  siteId: "wreck",
  siteName: "Wreck",
  reason: "weather",
  note: "Swell on the reef",
};

function typed(site: ExecutedDiveSite, name: string, siteId: string) {
  return executedDiveSiteReducer(site, { type: "siteTyped", name, siteId, plannedSiteId: "reef" });
}

it("drops the explanation when the site is corrected to the plan", () => {
  expect(typed(elsewhere, "Reef", "reef")).toEqual({
    siteId: "reef",
    siteName: "Reef",
    reason: "",
    note: "",
  });
});

it("keeps the explanation while a name is half typed, and for another site", () => {
  expect(typed(elsewhere, "Re", "")).toEqual({ ...elsewhere, siteId: "", siteName: "Re" });
  expect(typed(elsewhere, "Wall", "wall")).toMatchObject({ reason: "weather" });
});

it("keeps a saved explanation on a dive already at the planned site", () => {
  const saved = { ...elsewhere, siteId: "reef", siteName: "Reef" };
  expect(typed(saved, "Reef", "reef")).toEqual(saved);
});
