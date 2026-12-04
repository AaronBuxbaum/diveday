import { describe, expect, it } from "vitest";

import { deadBranches, IDLE_DAYS } from "./branch-gc.mjs";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 4);
const old = now - (IDLE_DAYS + 1) * DAY;
const fresh = now - 2 * DAY;

describe("deadBranches", () => {
  it("deletes an old agent branch no open pull request uses, oldest first", () => {
    const branches = [
      { name: "claude/abandoned", committedAt: old },
      { name: "codex/older", committedAt: old - DAY },
    ];
    expect(deadBranches({ branches, live: new Set(), now }).map((b) => b.name)).toEqual([
      "codex/older",
      "claude/abandoned",
    ]);
  });

  it("leaves alone a branch an open pull request has as head or base", () => {
    const branches = [
      { name: "claude/head", committedAt: old },
      { name: "claude/stack-base", committedAt: old },
    ];
    const live = new Set(["claude/head", "claude/stack-base"]);
    expect(deadBranches({ branches, live, now })).toEqual([]);
  });

  it("leaves alone a recent branch and every branch outside the agent namespaces", () => {
    const branches = [
      { name: "claude/just-pushed", committedAt: fresh },
      { name: "main", committedAt: old },
      { name: "aaron/experiment", committedAt: old },
    ];
    expect(deadBranches({ branches, live: new Set(), now })).toEqual([]);
  });
});
