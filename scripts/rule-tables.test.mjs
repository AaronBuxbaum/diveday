import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  holders,
  proseOnlyRules,
  renderPage,
  renderTable,
  ruleTableProblems,
} from "./rule-tables.mjs";

const all = [
  {
    id: "clock",
    kind: "lint",
    holder: "Biome rule `clock`",
    sentence: "read time through the clock.",
  },
  {
    id: "copy",
    kind: "guard",
    holder: "pnpm check:repo copy",
    sentence: "Copy comes from a bundle | always.",
  },
];

describe("rule-tables", () => {
  it("renders the assigned holders, guards first, with pipes escaped", () => {
    expect(renderTable("domain", all, { domain: ["clock", "copy"] }).split("\n")).toEqual([
      "## domain",
      "",
      "| Holder | Holds |",
      "| --- | --- |",
      "| pnpm check:repo copy | Copy comes from a bundle \\| always. |",
      "| Biome rule `clock` | read time through the clock. |",
    ]);
    expect(renderPage(all, { domain: ["clock"], db: [] })).toMatch(
      /^# Held by a machine\n[\s\S]*## domain[\s\S]*## db/,
    );
  });

  it("counts the rules that name no holder", () => {
    const text = [
      "---",
      "paths:",
      '  - "src/**"',
      "---",
      "- **Time** comes from the clock (Biome rule `clock`).",
      "- **Copy** is checked by `pnpm check:repo copy`.",
      "- **Delight** first.",
      "- **Proven** by `src/lib/a.test.ts`.",
    ].join("\n");
    expect(proseOnlyRules(text, all)).toEqual({ rules: 4, proseOnly: 1 });
  });

  it("refuses a holder no rule file owns, an assignment to nothing, and a missing rule file", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "rule-tables-"));
    mkdirSync(path.join(root, ".claude/rules"), { recursive: true });
    mkdirSync(path.join(root, "scripts/lint-rules"), { recursive: true });
    writeFileSync(path.join(root, ".claude/rules/domain.md"), "# Domain\n");
    writeFileSync(
      path.join(root, "scripts/lint-rules/clock.grit"),
      'message="clock: read time through the clock. More."',
    );
    expect(holders(root, [])).toEqual([
      {
        id: "clock",
        kind: "lint",
        holder: "Biome rule `clock`",
        sentence: "read time through the clock.",
      },
    ]);
    const { problems } = ruleTableProblems(root, { domain: ["clock", "gone"], db: [] }, all);
    expect(problems).toEqual([
      expect.stringContaining("pnpm check:repo copy belongs to no rule file"),
      expect.stringContaining('the rule files name "gone"'),
      expect.stringContaining(".claude/rules/db.md, which does not exist"),
    ]);
  });

  it("finds every holder a rule file that exists", () => {
    expect(ruleTableProblems().problems).toEqual([]);
  });
});
