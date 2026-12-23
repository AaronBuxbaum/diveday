import { describe, expect, it } from "vitest";
import { diveDraftReducer, openingDiveDraft } from "./add-panel-dives";

describe("diveDraftReducer", () => {
  it("mounts the plan only once there is a reason to", () => {
    expect(openingDiveDraft({ startExpanded: false, siteId: "" }).seed).toBeNull();
    expect(openingDiveDraft({ startExpanded: false, siteId: "s1" }).seed).toEqual({
      count: 2,
      siteId: "s1",
    });
    expect(openingDiveDraft({ startExpanded: true, siteId: "" }).view).toBe("full");
  });

  it("seeds the plan from the quick row once and keeps it through a collapse", () => {
    let draft = openingDiveDraft({ startExpanded: false, siteId: "" });
    draft = diveDraftReducer(draft, { type: "counted", count: 3 });
    draft = diveDraftReducer(draft, { type: "sited", siteId: "s1" });
    draft = diveDraftReducer(draft, { type: "toggled" });
    expect(draft).toMatchObject({ view: "full", seed: { count: 3, siteId: "s1" } });
    draft = diveDraftReducer(draft, { type: "toggled" });
    draft = diveDraftReducer(draft, { type: "counted", count: 1 });
    draft = diveDraftReducer(draft, { type: "toggled" });
    expect(draft).toMatchObject({ view: "full", count: 1, seed: { count: 3, siteId: "s1" } });
  });
});
