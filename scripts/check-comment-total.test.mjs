import { describe, expect, it } from "vitest";
import { compareTotals, folderOf, isHeldScript, totalsByFolder } from "./check-comment-total.mjs";

describe("folderOf", () => {
  it("totals a file under its first folder of src, and e2e as one", () => {
    expect(folderOf("src/db/schema/core.ts")).toBe("src/db");
    expect(folderOf("src/proxy.ts")).toBe("src");
    expect(folderOf("e2e/helpers/day.ts")).toBe("e2e");
  });

  it("totals every script under one folder, subfolders included", () => {
    expect(folderOf("scripts/check-voice.mjs")).toBe("scripts");
    expect(folderOf("scripts/mutation/floors.mjs")).toBe("scripts");
  });
});

describe("isHeldScript", () => {
  it("holds a non-test .mjs under scripts and leaves tests and other files alone", () => {
    expect(isHeldScript("scripts/check-voice.mjs")).toBe(true);
    expect(isHeldScript("scripts/mutation/floors.mjs")).toBe(true);
    expect(isHeldScript("scripts/check-voice.test.mjs")).toBe(false);
    expect(isHeldScript("scripts/persona-bots/topology.ts")).toBe(false);
    expect(isHeldScript("src/lib/a.mjs")).toBe(false);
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

  it("refuses a rise in the scripts folder", () => {
    const refusals = compareTotals({ scripts: 101 }, { scripts: 100 });
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain("scripts: 101 comment lines, 100 allowed");
  });

  it("leaves alone a folder at or below its allowance", () => {
    expect(compareTotals({ "src/db": 5, e2e: 2 }, { "src/db": 5, e2e: 9 })).toEqual([]);
  });
});
