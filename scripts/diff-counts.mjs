import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { readBounded } from "./subprocess.mjs";

/**
 * The shared body of a guard that lets a count only fall across a change: it diffs the branch
 * against its merge base with the trunk, so nothing is banked and no baseline is kept.
 */

function git(root, args) {
  try {
    return readBounded("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      timeoutMs: 60_000,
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

const BASE_SOURCES = new Map();

function baseSources(root, base, changes) {
  const key = `${root}\0${base}`;
  const known = BASE_SOURCES.get(key);
  if (known) return known;
  const sources = new Map();
  BASE_SOURCES.set(key, sources);
  const paths = [];
  for (const { status, from } of changes) {
    if (status === "A") continue;
    if (/[\n\r]/.test(from)) sources.set(from, git(root, ["show", `${base}:${from}`]) ?? "");
    else paths.push(from);
  }
  if (paths.length === 0) return sources;
  let out;
  try {
    out = readBounded("git", ["cat-file", "--batch"], {
      cwd: root,
      input: paths.map((file) => `${base}:${file}\n`).join(""),
      maxBuffer: 1024 * 1024 * 1024,
      stdio: ["pipe", "pipe", "ignore"],
      timeoutMs: 60_000,
    });
  } catch {
    return sources;
  }
  let at = 0;
  for (const file of paths) {
    const lineEnd = out.indexOf(0x0a, at);
    if (lineEnd === -1) break;
    const [, type, size] = out.toString("utf8", at, lineEnd).split(" ");
    at = lineEnd + 1;
    if (type !== "blob") continue;
    const length = Number(size);
    sources.set(file, out.toString("utf8", at, at + length));
    at += length + 1;
  }
  return sources;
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

export function changedSources({ held, root = process.cwd() }) {
  const base = mergeBase(root);
  if (base === null) return null;
  const changed = changedFiles(root, base);
  const atBase = baseSources(root, base, changed);
  const files = changed.map(({ status, from, to }) => {
    const before = status !== "A" && held(from) ? (atBase.get(from) ?? "") : "";
    let after = "";
    if (status !== "D" && held(to)) {
      try {
        after = readFileSync(path.join(root, to), "utf8");
      } catch {
        after = "";
      }
    }
    return { file: status === "D" ? from : to, from, before, after, added: status === "A" };
  });
  return { base, files };
}

/**
 * Run one such guard and return its exit code.
 *
 * @param {{ guard: string, noun: string, fix: string, rule: string, held: (file: string) => boolean, count: (source: string, file: string) => number, root?: string }} options
 */
export function diffCounts({ guard, noun, fix, rule, held, count, root = process.cwd() }) {
  const diff = changedSources({ held, root });
  if (diff === null) {
    console.log(`${guard}: no merge base with the trunk to diff against, nothing compared`);
    return 0;
  }
  const changes = diff.files
    .map(({ file, from, before, after, added }) => ({
      file,
      before: count(before, from),
      after: count(after, file),
      added,
    }))
    .filter(({ before, after }) => before > 0 || after > 0);
  const violations = compareCounts(changes, { noun, fix });
  if (violations.length > 0) {
    console.error(`${guard} violations:\n${violations.map((v) => `- ${v}`).join("\n")}`);
    console.error(`The rule: ${rule}.`);
    return 1;
  }
  const removed =
    changes.reduce((sum, change) => sum + change.before, 0) -
    changes.reduce((sum, change) => sum + change.after, 0);
  console.log(`${guard}: ok, no ${noun} added (${removed} removed) since ${diff.base.slice(0, 9)}`);
  return 0;
}
