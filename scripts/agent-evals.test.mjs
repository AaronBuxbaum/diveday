import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { gradeRecordings } from "./agent-eval-score.mjs";
import { armReport, loadTasks, parseArms, readRecordings, validateTasks } from "./agent-evals.mjs";

const RECORDINGS = path.join(import.meta.dirname, "../evals/agents/recordings");

describe("agent-evals tasks", () => {
  it("loads tasks that validate offline", () => {
    expect(validateTasks(loadTasks())).toEqual([]);
  });

  it("refuses a prompt that gives the test away, an unknown probe and a missing commit", () => {
    const task = {
      id: "t",
      sha: "abc",
      source: "s",
      prompt: "Plan only.",
      probes: { magic: true },
    };
    expect(validateTasks([task], () => false)).toEqual([
      "t: the prompt gives the test away; write it as a person would",
      "t: unknown probe magic",
      "t: commit abc is not in this clone",
    ]);
    expect(validateTasks([])).toEqual(["no tasks"]);
  });

  it("reads arms from name=ref arguments", () => {
    expect(parseArms(["--run", "base=origin/main", "aa=HEAD", "--runs", "3"])).toEqual([
      { name: "base", ref: "origin/main" },
      { name: "aa", ref: "HEAD" },
    ]);
  });
});

describe("the recorded calibration", () => {
  it("grades the committed recordings into a calibrated report without a model call", () => {
    const { arms, failures } = gradeRecordings(loadTasks(), readRecordings(RECORDINGS));
    const report = armReport(arms, failures);
    expect(report).toMatch(/^base: score \d\.\d\d \[/m);
    expect(report).toContain("calibration: ok");
  });

  it("asks for a hidden test's file, not a commit", () => {
    const task = {
      id: "a",
      sha: "abc",
      prompt: "Fix it.",
      source: "db.md",
      probes: { outcome: { "src/a.test.ts": "evals/agents/hidden/none.test.ts.txt" } },
    };
    expect(validateTasks([task], (sha) => sha === "abc")).toEqual([
      "a: no hidden test evals/agents/hidden/none.test.ts.txt",
    ]);
  });

  it("leaves a prepared trial that no one has measured out of the score", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "agent-evals-test-"));
    try {
      writeFileSync(path.join(dir, "base-a-1.trial.json"), JSON.stringify({ task: "a" }));
      writeFileSync(path.join(dir, "base-b-1.json"), JSON.stringify({ task: "b" }));
      expect(readRecordings(dir).map(({ task }) => task)).toEqual(["b"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names the calibration failure when the knock-out arm is missing a drop", () => {
    const { arms } = gradeRecordings(loadTasks(), readRecordings(RECORDINGS));
    expect(armReport({ ...arms, knockout: arms.base })).toContain("calibration: FAILED");
  });
});
