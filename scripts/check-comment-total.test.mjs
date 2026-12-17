import { describe, expect, it } from "vitest";
import { compareTotals, folderOf, totalsByFolder } from "./check-comment-total.mjs";

describe("folderOf", () => {
  it("totals a file under its first folder of src, and e2e as one", () => {
    expect(folderOf("src/db/schema/core.ts")).toBe("src/db");
    expect(folderOf("src/proxy.ts")).toBe("src");
    expect(folderOf("e2e/helpers/day.ts")).toBe("e2e");
  });
});

describe("totalsByFolder", () => {
  it("adds the files of a folder and leaves out a folder with none", () => {
    expect(
      totalsByFolder([
        { file: "src/db/a.ts", count: 2 },
        { file: "src/db/b/c.ts", count: 3 },
        { file: "src/lib/d.ts", count: 0 },
        { file: "e2e/x.spec.ts", count: 1 },
      ]),
    ).toEqual({ "src/db": 5, e2e: 1 });
  });
});

describe("compareTotals", () => {
  it("refuses a folder above its allowance and one with no allowance", () => {
    const refusals = compareTotals({ "src/db": 6, "src/new": 1 }, { "src/db": 5 });
    expect(refusals).toHaveLength(2);
    expect(refusals[0]).toContain("src/db: 6 comment lines, 5 allowed");
    expect(refusals[1]).toContain("src/new: 1 comment lines, 0 allowed");
  });

  it("leaves alone a folder at or below its allowance", () => {
    expect(compareTotals({ "src/db": 5, e2e: 2 }, { "src/db": 5, e2e: 9 })).toEqual([]);
  });
});
