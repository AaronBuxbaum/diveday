// The lines a branch added or changed, from `git diff -U0 -M <base>...HEAD`, on the new side
// (ADR 20261122-diff-mutation-testing). A deleted file produces nothing. A renamed file is
// diffed against its old path, so a move drills only the lines whose text changed; a file git
// does not pair with an old path is drilled whole, like any added file.

import { readBounded, SUBPROCESS_TIMEOUTS } from "../subprocess.mjs";

/**
 * `Map<path, Set<line>>` from the text of a `-U0` unified diff. A line the diff also removes
 * somewhere, word for word, was moved by a split or a rename, not changed: it is left out, one
 * removed line excusing one added line.
 */
export function changedLines(diffText) {
  const changed = new Map();
  const added = [];
  const removed = new Map();
  let current = null;
  let next = 0;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      current = target === "/dev/null" ? null : target.replace(/^b\//, "");
      if (current && !changed.has(current)) changed.set(current, new Set());
      continue;
    }
    if (line.startsWith("--- ")) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      next = Number(hunk[1]);
    } else if (line.startsWith("+") && current) {
      added.push({ file: current, line: next, text: line.slice(1).trim() });
      next += 1;
    } else if (line.startsWith("-")) {
      const text = line.slice(1).trim();
      removed.set(text, (removed.get(text) ?? 0) + 1);
    }
  }
  for (const { file, line, text } of added) {
    const spare = removed.get(text) ?? 0;
    if (text && spare > 0) removed.set(text, spare - 1);
    else changed.get(file).add(line);
  }
  for (const [file, lines] of changed) if (lines.size === 0) changed.delete(file);
  return changed;
}

/**
 * The `-U0` diff of `files` between the merge base of `base` and HEAD, and HEAD, with renames
 * paired: give a renamed file's old path too, or git cannot pair it.
 */
export function gitDiff(root, base, files) {
  if (files.length === 0) return "";
  return readBounded("git", ["diff", "-U0", "-M", "--no-color", `${base}...HEAD`, "--", ...files], {
    cwd: root,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Every path the branch touched since the merge base with `base`: `[{ path, from }]`, where
 * `from` is a renamed file's old path and `null` otherwise.
 */
export function gitChangedFiles(root, base) {
  return readBounded("git", ["diff", "--name-status", "-M", `${base}...HEAD`], {
    cwd: root,
    encoding: "utf8",
    timeoutMs: SUBPROCESS_TIMEOUTS.git,
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, first, second] = line.split("\t");
      return status.startsWith("R") ? { path: second, from: first } : { path: first, from: null };
    });
}

/** The commit HEAD names, or `null` outside a repository. */
export function gitHead(root, ref = "HEAD") {
  try {
    return readBounded("git", ["rev-parse", ref], {
      cwd: root,
      encoding: "utf8",
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}
