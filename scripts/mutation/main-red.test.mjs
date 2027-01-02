import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { newestJudgedRun, redFiles, redOnMain } from "./main-red.mjs";

const weekly = ["src/a.ts", "src/b.ts", "src/c.ts"];
const job = (name, conclusion) => ({ name, conclusion });

describe("which run speaks for main", () => {
  it("passes over a canceled run to the last one that finished", () => {
    const runs = [
      { id: 3, conclusion: "cancelled" },
      { id: 2, conclusion: "failure" },
      { id: 1, conclusion: "success" },
    ];
    expect(newestJudgedRun(runs)?.id).toBe(2);
    expect(newestJudgedRun([runs[0]])).toBeNull();
  });
});

describe("which files are red", () => {
  it("names each file whose drill did not pass, and no other job", () => {
    const jobs = [
      job("Files to drill", "success"),
      job("Drill src/a.ts", "failure"),
      job("Drill src/b.ts", "success"),
      job("Drill src/c.ts", "timed_out"),
      job("Report a red run", "success"),
    ];
    expect(redFiles(jobs, weekly)).toEqual(["src/a.ts", "src/c.ts"]);
  });

  it("names every file when the run died before drilling", () => {
    expect(redFiles([job("Files to drill", "failure")], weekly)).toEqual(weekly);
  });

  it("drops a red file the weekly run no longer drills", () => {
    expect(
      redFiles([job("Drill src/gone.ts", "failure"), job("Drill src/a.ts", "failure")], weekly),
    ).toEqual(["src/a.ts"]);
  });
});

describe("redOnMain", () => {
  const github = (conclusion, jobs) => (resource) =>
    resource.includes("/workflows/") ? { workflow_runs: [{ id: 7, conclusion }] } : { jobs };

  it("is empty when main's newest drill passed", () => {
    expect(redOnMain({ get: github("success", []), weekly, repo: "o/r" })).toEqual([]);
  });

  it("reads the red run's own jobs", () => {
    const get = github("failure", [job("Drill src/b.ts", "failure")]);
    expect(redOnMain({ get, weekly, repo: "o/r" })).toEqual(["src/b.ts"]);
  });

  it("throws when GitHub cannot answer, so the check is red and not silently green", () => {
    const get = () => {
      throw new Error("502");
    };
    expect(() => redOnMain({ get, weekly, repo: "o/r" })).toThrow("502");
  });
});

it("runs main's drills one after another, so the newest run has read every earlier one", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/mutation.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toContain(
    "concurrency:\n  group: mutation\n  cancel-in-progress: false\n  queue: max\n",
  );
});

it("reads the job name the weekly workflow gives each drill", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/mutation.yml", import.meta.url),
    "utf8",
  );
  expect(workflow).toContain(`name: Drill \${{ matrix.file }}`);
});
