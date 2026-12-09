import { describe, expect, it } from "vitest";
import { compareSurfaces, lineCount } from "./check-surface-size.mjs";

describe("lineCount", () => {
  it("counts lines the way an editor does", () => {
    expect(lineCount("")).toBe(0);
    expect(lineCount("a")).toBe(1);
    expect(lineCount("a\nb\n")).toBe(2);
    expect(lineCount("a\n\nb")).toBe(3);
  });
});

describe("the surface ratchet", () => {
  it("refuses growth, an unbanked fall and a surface with no baseline", () => {
    const totals = new Map([
      ["src/app/s", 120],
      ["src/app/(token)", 80],
      ["src/app/new", 5],
    ]);
    const violations = compareSurfaces(totals, { "src/app/s": 100, "src/app/(token)": 90 });
    expect(violations).toHaveLength(3);
    expect(violations.join("\n")).toMatch(/src\/app\/s: 120 lines, baseline allows 100/);
    expect(violations.join("\n")).toMatch(/\(token\): down to 80 from 90/);
    expect(violations.join("\n")).toMatch(/src\/app\/new: 5 lines and no baseline/);
  });

  it("leaves a tree that matches its baseline alone", () => {
    expect(compareSurfaces(new Map([["src/app/s", 100]]), { "src/app/s": 100 })).toEqual([]);
  });
});
