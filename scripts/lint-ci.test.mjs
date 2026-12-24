import { describe, expect, it, vi } from "vitest";
import { changedFiles, lintCI, lintCommands } from "./lint-ci.mjs";

const FULL = [["check", "."]];

describe("lint on a pull request", () => {
  it("runs the custom rules over the changed files only", () => {
    const [everything, rules, ...rest] = lintCommands([
      "src/a.ts",
      "src/app/s/[shopSlug]/page.tsx",
    ]);
    expect(everything).toEqual(["check", ".", "--skip=plugin"]);
    expect(rules.slice(0, 2)).toEqual(["lint", "--only=plugin"]);
    expect(rules.slice(-2)).toEqual(["src/a.ts", "src/app/s/[shopSlug]/page.tsx"]);
    expect(rest).toEqual([]);
  });

  it.each([
    "biome.json",
    "package.json",
    "pnpm-lock.yaml",
    "scripts/lint-ci.mjs",
    "scripts/lint-rules/bookingLinkDoor.grit",
  ])("runs every rule over every file when %s changes", (file) => {
    expect(lintCommands(["src/a.ts", file])).toEqual(FULL);
  });

  it("runs the full lint when git cannot name the changes", () => {
    const read = () => {
      throw new Error("bad revision");
    };
    expect(changedFiles("origin/gone", read)).toBeNull();
    expect(lintCommands(null)).toEqual(FULL);
  });

  it("skips only the rules pass when nothing is left to read", () => {
    expect(lintCommands([])).toEqual([["check", ".", "--skip=plugin"]]);
  });

  it("fails when either pass fails, and still runs both", () => {
    for (const statuses of [
      [1, 0],
      [0, 1],
    ]) {
      const run = vi.fn();
      for (const status of statuses) run.mockReturnValueOnce({ status });
      expect(lintCI("base", { run, read: () => "src/a.ts\0" })).toBe(1);
      expect(run).toHaveBeenCalledTimes(2);
    }
  });
});
