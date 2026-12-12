import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  BEGIN,
  END,
  holders,
  proseOnlyRules,
  renderTable,
  ruleTableProblems,
  withTable,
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
    holder: "pnpm check:copy",
    sentence: "Copy comes from a bundle | always.",
  },
];

describe("rule-tables", () => {
  it("renders the assigned holders, guards first, with pipes escaped", () => {
    const table = renderTable("domain", all, { domain: ["clock", "copy"] });
    expect(table.split("\n").slice(-3)).toEqual([
      "| pnpm check:copy | Copy comes from a bundle \\| always. |",
      "| Biome rule `clock` | read time through the clock. |",
      END,
    ]);
    expect(table.startsWith(BEGIN)).toBe(true);
  });

  it("appends the table once and replaces it after", () => {
    const once = withTable("# Rules\n", "T1");
    expect(once).toBe("# Rules\n\nT1\n");
    const table = `${BEGIN}\nold\n${END}`;
    expect(withTable(`# Rules\n\n${table}\n`, `${BEGIN}\nnew\n${END}`)).toBe(
      `# Rules\n\n${BEGIN}\nnew\n${END}\n`,
    );
  });

  it("counts the hand-written rules that name no holder", () => {
    const text = [
      "---",
      "paths:",
      '  - "src/**"',
      "---",
      "- **Time** comes from the clock (Biome rule `clock`).",
      "- **Copy** is checked by `pnpm check:copy`.",
      "- **Delight** first.",
      "- **Proven** by `src/lib/a.test.ts`.",
      BEGIN,
      "- **not counted**",
      END,
    ].join("\n");
    expect(proseOnlyRules(text, all)).toEqual({ rules: 4, proseOnly: 1 });
  });

  it("refuses a holder no rule file owns, an assignment to nothing, and a drifted table", () => {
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
      expect.stringContaining("pnpm check:copy belongs to no rule file"),
      expect.stringContaining('RULE_FILES names "gone"'),
      expect.stringContaining('.claude/rules/domain.md: its "Held by a machine" table drifted'),
      expect.stringContaining(".claude/rules/db.md, which does not exist"),
    ]);
  });

  it("holds the repository's rule files in step with the registry", () => {
    expect(ruleTableProblems().problems).toEqual([]);
  });
});
