#!/usr/bin/env node
// Runs the repo safeguard checks concurrently and reports every failure in one pass.
//
// This replaces a serial `pnpm check:x && pnpm check:y && ...` chain: that form pays a
// pnpm-plus-node startup per check and stops at the first failure, hiding any later
// failures a session would otherwise want to see and fix in the same pass. This script
// spawns `node scripts/check-*.mjs` directly (skipping the pnpm wrapper), waits for all
// of them, and prints a clean per-check block for each — success line or full failure
// output — then exits non-zero if any check failed.
//
// Does not modify any of the underlying check-*.mjs scripts; it only spawns them. It spawns every
// script whose header says `@guard <id>` (scripts/rules-registry.mjs); `pnpm check:repo <id>
// [flags]` runs that one with the flags. `--list` prints the index of the repo's written rules
// (every guard and rule test, the sentence it holds, its holder).
//
// @guard-off the runner that spawns the guards

import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkRepoRecord, checkRepoSummary, guardDocLine } from "./repo-check-report.mjs";
import { GUARDS, renderRegistry, rulesRegistry } from "./rules-registry.mjs";
import { captureBoundedAsync, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Every check below is a static/lint-style pass over the repo, not a build — none has ever
// legitimately needed more than a few seconds. Bounding each one means a single stuck check
// (a git subprocess wedged on a lock, a runaway glob) turns into a loud, specific failure
// within this many seconds instead of hanging the whole `pnpm check` — and everything that
// shells out to it — forever with no diagnosis.
//
// None of them reads the network. `check-follow-ups.mjs`, the one that does (it lists the live
// tracker through `scripts/tracker.mjs`), ran here until 2026-10-07 and made the live tracker a property of every branch: one malformed
// issue (#2036) turned every open pull request red. It now runs on a schedule
// (.github/workflows/follow-ups.yml) and as `pnpm check:follow-ups`.
const CHECK_TIMEOUT_MS = 90_000;

async function runCheck(label, scriptFile) {
  const result = await captureBoundedAsync(process.execPath, [path.join(__dirname, scriptFile)], {
    cwd: path.join(__dirname, ".."),
    timeoutMs: CHECK_TIMEOUT_MS,
  });
  return {
    label,
    scriptFile,
    code: result.timedOut ? 1 : result.status,
    stdout: result.stdout,
    stderr: result.timedOut
      ? `check:${label} timed out after ${CHECK_TIMEOUT_MS / 1000}s and was killed (this check should never take this long — a subprocess it shells out to is likely wedged)\n${result.stderr}`.trim()
      : result.stderr,
  };
}

if (process.argv.includes("--list")) {
  console.log(renderRegistry(await rulesRegistry(path.join(__dirname, ".."))));
  process.exit(0);
}

const [only, ...flags] = process.argv.slice(2).filter((arg) => arg !== "--");
if (only && !only.startsWith("-")) {
  const script = GUARDS.find(([id]) => id === only)?.[1];
  if (!script) {
    console.error(`check:repo: no guard "${only}"; one of ${GUARDS.map(([id]) => id).join(", ")}`);
    process.exit(1);
  }
  const { status } = runBounded(process.execPath, [path.join(__dirname, script), ...flags], {
    cwd: path.join(__dirname, ".."),
    stdio: "inherit",
    timeoutMs: SUBPROCESS_TIMEOUTS.nodeScript,
  });
  if (status !== 0) {
    const why = guardDocLine(only, (doc) => existsSync(path.join(__dirname, "..", doc)));
    if (why) console.error(why);
  }
  process.exit(status ?? 1);
}

const results = await Promise.all(GUARDS.map(([label, scriptFile]) => runCheck(label, scriptFile)));

let anyFailed = false;
for (const result of results) {
  const header = `check:${result.label} (${result.scriptFile})`;
  if (result.code === 0) {
    console.log(`== ${header}: ok ==`);
    if (result.stdout) console.log(result.stdout);
    if (result.stderr) console.log(result.stderr);
  } else {
    anyFailed = true;
    console.error(`== ${header}: FAILED (exit ${result.code}) ==`);
    if (result.stdout) console.error(result.stdout);
    if (result.stderr) console.error(result.stderr);
    const why = guardDocLine(result.label, (doc) => existsSync(path.join(__dirname, "..", doc)));
    if (why) console.error(why);
  }
}

// On CI: the failing guards by name in the job summary, and every guard's result as JSON for
// the `check-repo-results` artifact (`scripts/repo-check-report.mjs`).
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, checkRepoSummary(results));
}
if (process.env.CHECK_REPO_RESULTS) {
  const record = checkRepoRecord(results, {
    sha: process.env.GITHUB_SHA ?? "",
    ref: process.env.GITHUB_REF ?? "",
  });
  writeFileSync(process.env.CHECK_REPO_RESULTS, `${JSON.stringify(record, null, 2)}\n`);
}

if (anyFailed) {
  console.error("\ncheck:repo: one or more checks failed (see above)");
  process.exit(1);
}

console.log("\ncheck:repo: all checks passed");
