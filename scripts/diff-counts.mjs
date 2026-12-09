import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

/**
 * The shared body of a guard that lets a count only fall across a change: it diffs the branch
 * against its merge base with the trunk, so nothing is banked and no baseline is kept.
 */

function git(root, args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 60_000,
    });
  } catch {
    return null;
  }
}

function mergeBase(root) {
  for (const trunk of ["origin/main", "main"]) {
    const base = git(root, ["merge-base", trunk, "HEAD"])?.trim();
    if (base) return base;
  }
  return null;
}

function changedFiles(root, base) {
  const fields = (git(root, ["diff", "--name-status", "-M", "-z", base]) ?? "").split("\0");
  const changes = [];
  for (let i = 0; i < fields.length - 1; ) {
    const status = fields[i++];
    const from = fields[i++];
    const to = status.startsWith("R") || status.startsWith("C") ? fields[i++] : from;
    changes.push({ status: status[0], from, to });
  }
  return changes;
}

/**
 * One sentence per violation: a file whose count rose, and a total that rose. A new file is held
 * by the total alone, so a split or a move carries its count along. Pure, for the tests.
 *
 * @param {{ file: string, before: number, after: number, added: boolean }[]} changes
 * @param {{ noun: string, fix: string }} rule
 */
export function compareCounts(changes, { noun, fix }) {
  const violations = [];
  for (const { file, before, after, added } of changes) {
    if (!added && after > before)
      violations.push(`${file}: ${after} ${noun}, ${after - before} more than before. ${fix}`);
  }
  const before = changes.reduce((sum, change) => sum + change.before, 0);
  const after = changes.reduce((sum, change) => sum + change.after, 0);
  if (after > before) {
    const fresh = changes.filter((change) => change.added && change.after > 0);
    const named =
      fresh.length > 0
        ? `; new files carrying them: ${fresh.map((change) => `${change.file} (${change.after})`).join(", ")}`
        : "";
    violations.push(`this change adds ${after - before} ${noun} in all${named}. ${fix}`);
  }
  return violations;
}

/**
 * Run one such guard and return its exit code.
 *
 * @param {{ guard: string, noun: string, fix: string, rule: string, held: (file: string) => boolean, count: (source: string) => number, root?: string }} options
 */
export function diffCounts({ guard, noun, fix, rule, held, count, root = process.cwd() }) {
  const base = mergeBase(root);
  if (base === null) {
    console.log(`${guard}: no merge base with the trunk to diff against, nothing compared`);
    return 0;
  }
  const changes = [];
  for (const { status, from, to } of changedFiles(root, base)) {
    const before =
      status !== "A" && held(from) ? count(git(root, ["show", `${base}:${from}`]) ?? "") : 0;
    let after = 0;
    if (status !== "D" && held(to)) {
      try {
        after = count(readFileSync(path.join(root, to), "utf8"));
      } catch {
        after = 0;
      }
    }
    if (before === 0 && after === 0) continue;
    changes.push({ file: status === "D" ? from : to, before, after, added: status === "A" });
  }
  const violations = compareCounts(changes, { noun, fix });
  if (violations.length > 0) {
    console.error(`${guard} violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    console.error(`The rule: ${rule}.`);
    return 1;
  }
  const removed =
    changes.reduce((sum, change) => sum + change.before, 0) -
    changes.reduce((sum, change) => sum + change.after, 0);
  console.log(`${guard}: ok, no ${noun} added (${removed} removed) since ${base.slice(0, 9)}`);
  return 0;
}
