import { describe, expect, it } from "vitest";

import { hookTableProblems } from "./agent-layer.mjs";

const TABLE = [
  "| Event | Script | What it does |",
  "| --- | --- | --- |",
  "| `Stop` | `scripts/stray-processes.mjs` | reports |",
  "| `PreToolUse` on `Bash` | `scripts/guard-bash.mjs` | refuses |",
].join("\n");
const hook = (event, script) => ({
  event,
  command: `node "$CLAUDE_PROJECT_DIR/scripts/${script}"`,
});

describe("the session-hooks table and the wired hooks", () => {
  it("passes when every wired hook has its row and every row is wired", () => {
    expect(
      hookTableProblems(TABLE, [
        hook("Stop", "stray-processes.mjs"),
        hook("PreToolUse", "guard-bash.mjs"),
      ]),
    ).toEqual([]);
  });

  it("names a wired hook with no row, and a row no hook runs", () => {
    const problems = hookTableProblems(TABLE, [
      hook("Stop", "stray-processes.mjs"),
      hook("SubagentStop", "stray-processes.mjs"),
    ]);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain("wires SubagentStop scripts/stray-processes.mjs");
    expect(problems[1]).toContain(
      "describes PreToolUse scripts/guard-bash.mjs, which no hook runs",
    );
  });
});
