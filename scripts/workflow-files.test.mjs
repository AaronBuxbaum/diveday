import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ciFiles, isWorkflow } from "./workflow-files.mjs";

describe("ciFiles", () => {
  it("reads every workflow and composite action, sorted, without dependabot's file", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "workflow-files-"));
    const files = {
      ".github/workflows/ci.yml": "ci",
      ".github/workflows/b.yaml": "b",
      ".github/actions/setup/action.yml": "setup",
      ".github/dependabot.yml": "updates",
      ".github/CODEOWNERS": "* owner",
    };
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.join(root, path.dirname(file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }
    const read = await ciFiles(root);
    expect(read).toEqual([
      [".github/actions/setup/action.yml", "setup"],
      [".github/workflows/b.yaml", "b"],
      [".github/workflows/ci.yml", "ci"],
    ]);
    expect(read.filter(isWorkflow).map(([file]) => file)).toEqual([
      ".github/workflows/b.yaml",
      ".github/workflows/ci.yml",
    ]);
  });
});

describe("the repository's workflows", () => {
  const PIPED_QUIET_GREP = /\|\s*[ef]?grep\s+-\w*q/;

  it("never pipe into a quiet grep, which stops reading early and fails the pipe at random", async () => {
    expect("printf a | grep -Eq a").toMatch(PIPED_QUIET_GREP);
    const files = await ciFiles(path.join(import.meta.dirname, ".."));
    expect(files.length).toBeGreaterThan(10);
    expect(
      files.flatMap(([file, text]) =>
        text
          .split("\n")
          .filter((line) => PIPED_QUIET_GREP.test(line))
          .map((line) => `${file}: ${line.trim()}`),
      ),
    ).toEqual([]);
  });
});
