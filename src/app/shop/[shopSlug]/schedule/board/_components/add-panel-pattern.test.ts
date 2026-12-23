import { describe, expect, it } from "vitest";
import { crewAboard, type PatternFill, patternFillReducer } from "./add-panel-pattern";
import type { BuilderPattern } from "./builder-types";

const pattern: BuilderPattern = {
  weekday: 6,
  sampledDays: 4,
  fields: { title: "Reef" },
  crew: [
    { id: "p1", name: "Keiko" },
    { id: "p2", name: "Ana" },
  ],
  alsoUsual: null,
};
const none: PatternFill = { at: "none" };
const found = patternFillReducer(none, { type: "found", pattern });
const filled = patternFillReducer(found, { type: "filled" });

describe("patternFillReducer", () => {
  it("puts nobody aboard until the pattern is in the form", () => {
    expect(crewAboard(found)).toEqual([]);
    expect(crewAboard(filled)).toEqual(pattern.crew);
  });

  it("fills nothing without a pattern", () => {
    expect(patternFillReducer(none, { type: "filled" })).toBe(none);
  });

  it("keeps what is in the form when the weekday is read again", () => {
    expect(patternFillReducer(filled, { type: "found", pattern })).toBe(filled);
  });

  it("takes one person off and leaves the pattern as it was", () => {
    const without = patternFillReducer(filled, { type: "crewRemoved", id: "p1" });
    expect(crewAboard(without)).toEqual([{ id: "p2", name: "Ana" }]);
    expect(without).toMatchObject({ pattern });
    expect(patternFillReducer(found, { type: "crewRemoved", id: "p1" })).toBe(found);
  });

  it("starts blank with neither pattern nor crew", () => {
    expect(patternFillReducer(filled, { type: "blanked" })).toEqual(none);
  });
});
