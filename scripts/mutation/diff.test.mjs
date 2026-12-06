import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { readBounded, SUBPROCESS_TIMEOUTS } from "../subprocess.mjs";
import { gitChangedFiles } from "./diff.mjs";
import { mutantsFor } from "./engine.mjs";
import { planTargets } from "./run.mjs";

// A move from outside the drill's scope (src/components) into it (a money directory) must be
// diffed against its old path: only the lines whose text changed are broken.
const OLD = "src/components/settle.ts";
const NEW = "src/lib/money/payments/settle.ts";
const SOURCE = [
  'import { cap } from "./cap";',
  "",
  "export function settle(total: number, paid: number) {",
  "  if (paid < 0) return null;",
  "  const owed = total - paid;",
  "  if (owed > cap) return cap;",
  "  return owed;",
  "}",
  "",
  "export function refundable(paid: number) {",
  "  return paid > 0;",
  "}",
  "",
].join("\n");

let root = null;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = null;
});

function git(...args) {
  return readBounded(
    "git",
    ["-c", "user.name=drill", "-c", "user.email=drill@example.invalid", ...args],
    { cwd: root, encoding: "utf8", timeoutMs: SUBPROCESS_TIMEOUTS.git },
  );
}

function write(file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

/** A repository whose `main` holds OLD and whose HEAD moved it to NEW as `text`. */
function moved(text) {
  root = mkdtempSync(path.join(tmpdir(), "drill-rename-"));
  git("init", "-q", "-b", "main");
  write(OLD, SOURCE);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "move");
  rmSync(path.join(root, OLD));
  write(NEW, text);
  git("add", "-A");
  git("commit", "-q", "-m", "move");
  return planTargets(root, { mode: "diff", base: "main" });
}

const candidates = (target) =>
  mutantsFor(target.file, readFileSync(path.join(root, target.file), "utf8"), {
    lines: target.lines,
  }).mutants;

describe("planTargets on a moved file", () => {
  it("names the old path of a rename", () => {
    moved(SOURCE);
    expect(gitChangedFiles(root, "main")).toEqual([{ path: NEW, from: OLD }]);
  });

  it("drills nothing for a pure move", () => {
    expect(moved(SOURCE)).toEqual([]);
  });

  it("breaks no import path a move rewrote", () => {
    const targets = moved(SOURCE.replace('"./cap"', '"@/components/cap"'));
    expect(targets.map((target) => [target.file, [...target.lines]])).toEqual([[NEW, [1]]]);
    expect(candidates(targets[0])).toEqual([]);
  });

  it("breaks the one line a move also edited", () => {
    const targets = moved(SOURCE.replace("if (owed > cap)", "if (owed >= cap)"));
    expect(targets).toMatchObject([{ file: NEW, class: "money", changedLines: 1 }]);
    expect([...targets[0].lines]).toEqual([6]);
    const found = candidates(targets[0]);
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((mutant) => mutant.line))).toEqual(new Set([6]));
  });
});
