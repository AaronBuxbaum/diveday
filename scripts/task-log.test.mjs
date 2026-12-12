import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { decisionLogPath, decisionRow, logDecision } from "./task-log.mjs";

const AT = new Date("2026-12-11T03:00:00.000Z");
const roots = [];
const scratch = () => {
  const root = mkdtempSync(path.join(tmpdir(), "task-log-"));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("the decision log", () => {
  it("appends one row per decision under a header, to a file per branch", () => {
    const root = scratch();
    const first = logDecision(
      root,
      "claude/night-run",
      ["skipped #412", "needs a human pricing call", "gh api repos/o/r/issues/412", "yes"],
      AT,
    );
    logDecision(root, "claude/night-run", ["merged order", "CI green", "pnpm gates", "NO"], AT);
    expect(first.file).toBe(decisionLogPath(root, "claude/night-run"));
    expect(first.file).toMatch(/\.agent-out\/decisions\/claude_night-run\.tsv$/);
    expect(readFileSync(first.file, "utf8").split("\n")).toEqual([
      "time\tdecision\twhy\tevidence\treversible",
      "2026-12-11T03:00:00.000Z\tskipped #412\tneeds a human pricing call\tgh api repos/o/r/issues/412\tyes",
      "2026-12-11T03:00:00.000Z\tmerged order\tCI green\tpnpm gates\tno",
      "",
    ]);
  });

  it("keeps a row on one line when a field carries a tab or a newline", () => {
    expect(decisionRow(["a\tb", "line one\nline two", "x", "yes"], AT).row).toBe(
      "2026-12-11T03:00:00.000Z\ta b\tline one line two\tx\tyes",
    );
  });

  it("refuses a row missing a field or with reversible not yes or no, naming the usage", () => {
    expect(decisionRow(["a", "b"], AT).error).toMatch(
      /missing evidence, reversible\. Usage: pnpm task:log/,
    );
    expect(decisionRow(["a", "b", "c", "maybe"], AT).error).toMatch(/reversible is yes or no/);
  });

  it("writes nothing for a refused row", () => {
    const root = scratch();
    expect(logDecision(root, "b", ["a"], AT).error).toBeDefined();
    expect(() => readFileSync(decisionLogPath(root, "b"))).toThrow();
  });
});
