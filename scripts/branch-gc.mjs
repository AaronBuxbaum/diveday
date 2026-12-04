#!/usr/bin/env node
/**
 * Delete the remote agent branches nobody will come back to.
 *
 * `delete_branch_on_merge` removes a branch whose pull request merged, but a closed, abandoned or
 * never-opened branch stays on `origin` for good, and every session start fetches `claude/*`
 * (scripts/session-context.mjs), so each one costs a little time and adds noise to stack
 * discovery. A branch under {@link PREFIXES} goes when no open pull request has it as its head or
 * its base and its tip commit is older than {@link IDLE_DAYS} days. Anything else is kept.
 *
 *   node scripts/branch-gc.mjs           # list what would go and what stays, and why
 *   node scripts/branch-gc.mjs --apply   # delete them (.github/workflows/branch-gc.yml, weekly)
 *
 * Exit 2 is SKIPPED, as in expire-claims.mjs: git or GitHub could not answer, nothing was deleted.
 */

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
import { tracker } from "./tracker.mjs";

/** Branch namespaces agents create; a human's branch is never touched. */
export const PREFIXES = ["claude/", "codex/"];
export const IDLE_DAYS = 14;
const DAY_MS = 86_400_000;
/** Refs per `git push --delete`, so one command line stays short. */
const BATCH = 50;

/**
 * The branches to delete, oldest first. `branches` are `{ name, committedAt }` (ms since the
 * epoch), `live` the branch names an open pull request uses as head or base.
 */
export function deadBranches({ branches, live, now, idleDays = IDLE_DAYS }) {
  return branches
    .filter(({ name }) => PREFIXES.some((prefix) => name.startsWith(prefix)))
    .filter(({ name }) => !live.has(name))
    .filter(({ committedAt }) => now - committedAt > idleDays * DAY_MS)
    .sort((a, b) => a.committedAt - b.committedAt);
}

function git(args, timeoutMs = SUBPROCESS_TIMEOUTS.git) {
  const result = runBounded("git", args, {
    encoding: "utf8",
    timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr ?? ""}`);
  return String(result.stdout ?? "");
}

/** No `--depth`: a shallow fetch into a full clone would make every worktree sharing it shallow. */
function remoteAgentBranches() {
  git(
    [
      "fetch",
      "--quiet",
      "--prune",
      "origin",
      ...PREFIXES.map((prefix) => `+refs/heads/${prefix}*:refs/remotes/origin/${prefix}*`),
    ],
    SUBPROCESS_TIMEOUTS.gitFetch,
  );
  return git([
    "for-each-ref",
    "--format=%(refname:lstrip=3)\t%(committerdate:unix)",
    ...PREFIXES.map((prefix) => `refs/remotes/origin/${prefix}`),
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, seconds] = line.split("\t");
      return { name, committedAt: Number(seconds) * 1000 };
    });
}

function main() {
  const apply = process.argv.includes("--apply");
  const live = new Set(
    tracker()
      .listPulls({ state: "open" })
      .flatMap((pull) => [pull.headRefName, pull.baseRefName]),
  );
  const branches = remoteAgentBranches();
  const dead = deadBranches({ branches, live, now: Date.now() });
  for (const { name, committedAt } of dead) {
    console.log(
      `${apply ? "delete" : "would delete"} ${name} (last commit ${new Date(committedAt).toISOString().slice(0, 10)})`,
    );
  }
  if (apply) {
    for (let at = 0; at < dead.length; at += BATCH) {
      const names = dead.slice(at, at + BATCH).map(({ name }) => name);
      git(["push", "--quiet", "origin", "--delete", ...names], SUBPROCESS_TIMEOUTS.gitFetch);
    }
  }
  console.log(
    `branch-gc: ${dead.length} of ${branches.length} agent branches have no open pull request and no commit in ${IDLE_DAYS} days${apply ? " — deleted" : " (dry run; --apply to delete)"}`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(
      `branch-gc: SKIPPED — ${String(error?.message ?? error)
        .split("\n")[0]
        .slice(0, 300)}`,
    );
    process.exit(2);
  }
}
