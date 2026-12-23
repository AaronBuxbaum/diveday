import { describe, expect, it } from "vitest";
import { compareSurfaces, lineCount } from "./check-page-length.mjs";

describe("lineCount", () => {
  it("does not count a trailing newline as a line", () => {
    expect(lineCount("a\nb\n")).toBe(2);
  });
});

describe("the surface limit", () => {
  it("refuses a surface over its limit and leaves one at it alone", () => {
    const limits = { "src/app/s": 100 };
    expect(compareSurfaces(new Map([["src/app/s", 101]]), limits)).toHaveLength(1);
    expect(compareSurfaces(new Map([["src/app/s", 100]]), limits)).toEqual([]);
  });
});
