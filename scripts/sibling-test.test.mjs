import path from "node:path";
import { describe, expect, it } from "vitest";

import { FAST_PROJECTS, failureReport, siblingTests, vitestArguments } from "./sibling-test.mjs";

const root = path.resolve("/repo");
const tree = {
  "src/lib/time": [
    "clock.ts",
    "clock.test.ts",
    "clock.frozen.test.ts",
    "clock-zone.test.ts",
    "format.ts",
  ],
  "src/app/shop": ["page.tsx", "page.notices.test.ts", "page-body.tsx", "page.test-support.ts"],
  scripts: ["check-repo.mjs", "check-repo.test.mjs"],
};
const list = (directory) => tree[directory] ?? [];

describe("which tests an edit runs", () => {
  it("runs foo.test.* and foo.<case>.test.* beside foo, and nothing that only shares a prefix", () => {
    expect(siblingTests("src/lib/time/clock.ts", list, root)).toEqual([
      "src/lib/time/clock.frozen.test.ts",
      "src/lib/time/clock.test.ts",
    ]);
    expect(siblingTests(path.join(root, "src/app/shop/page.tsx"), list, root)).toEqual([
      "src/app/shop/page.notices.test.ts",
    ]);
    expect(siblingTests("scripts/check-repo.mjs", list, root)).toEqual([
      "scripts/check-repo.test.mjs",
    ]);
  });

  it("runs an edited test itself", () => {
    expect(siblingTests("src/lib/time/clock.test.ts", list, root)).toEqual([
      "src/lib/time/clock.test.ts",
    ]);
  });

  it("runs nothing for a file without tests, a doc, or a path outside the repository", () => {
    for (const file of [
      "src/lib/time/format.ts",
      "src/app/shop/page-body.tsx",
      "AGENTS.md",
      "../x/clock.ts",
      "node_modules/a/clock.ts",
      undefined,
    ]) {
      expect(siblingTests(file, list, root), String(file)).toEqual([]);
    }
  });
});

describe("how it runs them", () => {
  it("asks only the projects with no database and no browser, and passes when none applies", () => {
    const args = vitestArguments(["src/lib/time/clock.test.ts"]);
    expect(args.slice(0, 2)).toEqual(["run", "src/lib/time/clock.test.ts"]);
    for (const project of FAST_PROJECTS) expect(args).toContain(project);
    expect(args).not.toContain("db");
    expect(args).not.toContain("ui");
    expect(args).toContain("--passWithNoTests");
  });

  it("hands back the tail of a failing run", () => {
    const output = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    const report = failureReport(output, 3);
    expect(report).toBe("line 97\nline 98\nline 99");
  });
});
