import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diffCounts } from "./diff-counts.mjs";

const RULE = {
  guard: "marks",
  noun: "marks",
  fix: "Remove it.",
  rule: "none",
  held: (file) => file.endsWith(".txt"),
  count: (source) => source.split("MARK").length - 1,
};

let root;
const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
const write = (file, text) => writeFileSync(path.join(root, file), text);

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "diff-counts-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  write("first.txt", "é — MARK\nplain\n");
  write("second.txt", "MARK MARK\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "work");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("diffCounts", () => {
  it("refuses a file whose count rose above its text at the merge base", () => {
    write("second.txt", "MARK MARK MARK\n");
    expect(diffCounts({ ...RULE, root })).toBe(1);
    expect(console.error.mock.calls.flat().join("\n")).toContain(
      "second.txt: 3 marks, 1 more than before",
    );
  });

  it("reads each base file whole when an earlier one holds multi-byte text", () => {
    write("first.txt", "é — MARK\nplain again\n");
    write("second.txt", "MARK MARK\nmore\n");
    expect(diffCounts({ ...RULE, root })).toBe(0);
  });

  it("reads a base file whose name holds a line break by itself, keeping the rest in step", () => {
    write("a\nb.txt", "MARK MARK MARK MARK\n");
    git("add", "-A");
    git("commit", "-q", "-m", "odd name");
    git("branch", "-f", "main");
    write("a\nb.txt", "MARK MARK MARK MARK\nmore\n");
    write("second.txt", "MARK MARK\nmore\n");
    expect(diffCounts({ ...RULE, root })).toBe(0);
  });

  it("leaves alone a fall, a deleted file and a file the rule does not hold", () => {
    write("second.txt", "MARK\n");
    rmSync(path.join(root, "first.txt"));
    write("notes.md", "MARK MARK MARK\n");
    expect(diffCounts({ ...RULE, root })).toBe(0);
  });
});
