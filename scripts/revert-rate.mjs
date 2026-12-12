// The revert rate: the share of the last thirty days' commits on a branch that undo an earlier one,
// one quality number a month for `pnpm agent:health`. A revert is `git revert`'s own subject or body.

import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const SEPARATOR = "\u001e";

/** `{ reverts, commits }` from `git log --format=%s%n%b<RS>` output. */
export function revertRate(log) {
  const commits = String(log)
    .split(SEPARATOR)
    .map((entry) => entry.trim())
    .filter(Boolean);
  const reverts = commits.filter(
    (entry) => /^Revert "/.test(entry) || /^This reverts commit [0-9a-f]{7,40}/m.test(entry),
  );
  return { reverts: reverts.length, commits: commits.length };
}

/** The revert rate of `ref` over the last `days` days. */
export function readRevertRate({ ref = "origin/main", days = 30, cwd = process.cwd() } = {}) {
  const log = readBounded(
    "git",
    ["log", `--since=${days}.days`, `--format=%s%n%b${SEPARATOR}`, ref],
    {
      cwd,
      encoding: "utf8",
      timeoutMs: SUBPROCESS_TIMEOUTS.git,
    },
  );
  return revertRate(log);
}
