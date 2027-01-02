// Bounded subprocess calls for scripts/.
// Async stages use runBoundedAsync: detached groups are reaped on timeout,
// completion, parent exit, SIGINT and SIGTERM; callers never own raw spawn.
//
// Every synchronous `spawnSync`/`execFileSync` here goes through one of the two wrappers below:
// an unbounded one hung `pnpm check` on a cloud runner with no output and no diagnosis.
// Synchronous calls cannot reap a process group, so they use Node's `timeout`, which kills the
// direct child; that is enough because the script only needs to stop waiting.
//
// `killSignal` is SIGKILL everywhere: a wedged process ignores a polite signal.
//
// Nothing here logs the command's environment, stdin or output (live AWS credentials, a secret on
// stdin). A timeout message names the binary, the argv and the bound, and nothing else.

import { execFileSync, spawn, spawnSync } from "node:child_process";

/** @typedef {{ timeoutMs: number, detached?: boolean }} Bound */
/** @typedef {{ status: number, signal?: NodeJS.Signals | null, error?: string }} Exit */
/** @typedef {{ status: number, timedOut: boolean, error?: Error, stdout: string, stderr: string, output: string }} Captured */

/** The shell exit code for "killed by a timeout" (`timeout(1)`), so a timeout reads differently from a failure in a CI log. */
export const TIMEOUT_EXIT_CODE = 124;

/**
 * The ceiling for each kind of call. Backstops against a wedge, not budgets: a ceiling that fires
 * on a slow honest run is worse than none (killing `cdk deploy` abandons CloudFormation mid-way).
 */
export const SUBPROCESS_TIMEOUTS = {
  /** One local `git` read (`rev-parse`, `log`, `blame`, `archive`). No network. */
  git: 60_000,
  /** One `git fetch` (`vercel-ignore-build.mjs`); the caller fails open, so a timeout builds rather than hangs. */
  gitFetch: 120_000,
  /** One `ps` read; `stray-processes.mjs` runs it as a `Stop` hook on every turn, and a hanging hook is the failure it reports. */
  processTable: 10_000,
  /** One AWS CLI API call: `sts`, `ssm`, `secretsmanager`, `s3control`. */
  awsApi: 60_000,
  /** `aws login`: a browser round trip. Likeliest to wedge: an agent session on a cloud runner waits for a browser nobody opens. */
  awsLogin: 300_000,
  /** `cdk synth` / `cdk diff` -- a local TypeScript compile and template render. */
  cdkSynth: 900_000,
  /** `cdk deploy` / `cdk bootstrap`: minutes, but cutting a real deploy off costs far more than noticing a hang late. */
  cdkDeploy: 2_700_000,
  /** One `vercel env` call. */
  vercelCli: 120_000,
  /** One `gh` call. */
  ghCli: 120_000,
  /** One registry-backed install of the pinned package manager, before dependency installation. */
  packageManagerBootstrap: 120_000,
  /** One `gh api` read inside a `PreToolUse` hook (`guard-bash.mjs`); the hook has ten seconds and fails open. */
  ghHookRead: 6_000,
  /** A sibling script in this repo that only reads and writes files. */
  nodeScript: 120_000,
  /** A sibling script the post-deploy wizard hands a whole step to; it must sit above the sum of that script's own bounded calls. */
  wizardStep: 900_000,
  /** One `drizzle-kit check`; under `check:repo`'s 90s per-check bound so a wedge names itself. */
  drizzleKitCheck: 60_000,
  /** The export-bundle snapshot test run with `-u` by `pnpm regen`; room for a cold vitest start on a busy runner. */
  regenerateSnapshot: 300_000,
  /** One step of `pnpm verify --push`; the slowest honest one is a wide `vitest --changed`, tens of minutes. */
  verifyPushStep: 3_600_000,
  siblingTest: 20_000,
  modelCheck: 600_000,
  toolDownload: 120_000,
  /** `pnpm db:migrate` inside the production build, while the previous release still serves. */
  migrate: 300_000,
  /** One `reg-suit run` (S3 baseline download, compare, upload); a wedged S3 call would otherwise hold a runner silently. */
  regSuitRun: 1_800_000,
  /** `pnpm build`; matches Vercel's own 45-minute build ceiling. */
  build: 2_700_000,
  /** One Biome pass from the `PostToolUse` hook (`format-touched.mjs`); it runs after every edit and must fire inside the harness's own bound. */
  biomeFile: 30_000,
  /** One `pnpm simulate:day` run; under the nightly workflow's thirty-minute job cap (`simulate-day.yml`). */
  simulateDay: 1_500_000,
  /** One `pnpm persona:bots` run; under the weekly workflow's thirty-minute job cap. */
  personaWalk: 1_200_000,
  /** One `aws s3 cp` of the newest full-cluster dump for the monthly restore drill (`restore-drill.mjs`). */
  dumpDownload: 600_000,
  /** One `pg_restore` into a scratch Neon branch; with the drill's other ceilings (`worstCaseMs`) it stays under the step timeout so the branch is still deleted. */
  pgRestore: 1_200_000,
  /** One breakage-drill run (`mutation/run.mjs`); a mutant that hits the ceiling counts as caught (an infinite loop), so these are floors: `breakLimit` allows twice the unbroken time when that is longer. */
  mutantRun: 30_000,
  mutantRunDb: 90_000,
  /** One Vitest run of one regression test (`review-proof.mjs`), at HEAD or at a reviewed commit. */
  regressionTest: 300_000,
  /** The unmutated baseline run, which builds the PGlite template on a cold runner. */
  mutationBaseline: 300_000,
};

/** Whether a `spawnSync` result or a caught `execFileSync` error is a timeout kill. */
export function isTimeout(errorOrResult) {
  if (!errorOrResult) return false;
  const error = errorOrResult instanceof Error ? errorOrResult : errorOrResult.error;
  return error?.code === "ETIMEDOUT";
}

function timeoutMessage(command, args, timeoutMs) {
  const argv = [command, ...(args ?? [])].join(" ");
  return `\`${argv}\` did not finish within ${timeoutMs / 1000}s and was killed. Nothing here waits on it any longer; rerun that command yourself to see what it is blocked on.`;
}

/**
 * A command is a program name or path and its arguments are strings, never a
 * shell line: `shell` is refused, and a NUL byte (which truncates a path at the
 * OS boundary) is rejected before anything is spawned.
 */
function requireArgv(command, args, options, caller) {
  const argv = [command, ...(args ?? [])];
  if (
    typeof command !== "string" ||
    command === "" ||
    argv.some((part) => typeof part !== "string" || part.includes("\0"))
  ) {
    throw new Error(
      `${caller} takes a program name and an array of string arguments, with no NUL bytes.`,
    );
  }
  if (options.shell) {
    throw new Error(`${caller} never runs through a shell; pass an argument array.`);
  }
}

function requireBound(timeoutMs, caller) {
  if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      `${caller} needs a timeoutMs. Pick one from SUBPROCESS_TIMEOUTS in scripts/subprocess.mjs, or add a new entry there with the reasoning for its ceiling.`,
    );
  }
}

/**
 * `spawnSync` with a required bound; a timeout reports on stderr and returns {@link TIMEOUT_EXIT_CODE} with an `error` naming the command.
 * @overload
 * @param {string} command
 * @param {string[]} args
 * @param {Bound & import("node:child_process").SpawnSyncOptionsWithStringEncoding} options
 * @returns {import("node:child_process").SpawnSyncReturns<string>}
 */
/**
 * @overload
 * @param {string} command
 * @param {string[]} args
 * @param {Bound & import("node:child_process").SpawnSyncOptions} options
 * @returns {import("node:child_process").SpawnSyncReturns<Buffer>}
 */
/**
 * @param {string} command
 * @param {string[]} args
 * @param {Partial<Bound> & import("node:child_process").SpawnSyncOptions} options
 * @returns {import("node:child_process").SpawnSyncReturns<string | Buffer>}
 */
export function runBounded(command, args, { timeoutMs, ...options } = {}) {
  requireBound(timeoutMs, "runBounded");
  requireArgv(command, args, options, "runBounded");
  const result = spawnSync(command, args, {
    killSignal: "SIGKILL",
    ...options,
    timeout: timeoutMs,
  });
  if (!isTimeout(result)) return result;
  const message = timeoutMessage(command, args, timeoutMs);
  console.error(message);
  return {
    ...result,
    status: TIMEOUT_EXIT_CODE,
    error: Object.assign(new Error(message), { code: "ETIMEDOUT" }),
  };
}

/**
 * `execFileSync` with a required bound; a timeout throws `ETIMEDOUT` naming the command, any other failure rethrows untouched so callers still read `error.stderr`.
 * @overload
 * @param {string} command
 * @param {string[]} args
 * @param {Bound & import("node:child_process").ExecFileSyncOptionsWithStringEncoding} options
 * @returns {string}
 */
/**
 * @overload
 * @param {string} command
 * @param {string[]} args
 * @param {Bound & import("node:child_process").ExecFileSyncOptions} options
 * @returns {Buffer}
 */
/**
 * @param {string} command
 * @param {string[]} args
 * @param {Partial<Bound> & import("node:child_process").ExecFileSyncOptions} options
 * @returns {string | Buffer}
 */
export function readBounded(command, args, { timeoutMs, ...options } = {}) {
  requireBound(timeoutMs, "readBounded");
  requireArgv(command, args, options, "readBounded");
  try {
    return execFileSync(command, args, {
      killSignal: "SIGKILL",
      ...options,
      timeout: timeoutMs,
    });
  } catch (error) {
    if (!isTimeout(error)) throw error;
    // Node's own message names neither the subcommand nor the bound; stdout/stderr are carried across.
    throw Object.assign(new Error(timeoutMessage(command, args, timeoutMs)), {
      code: "ETIMEDOUT",
      stdout: error.stdout,
      stderr: error.stderr,
    });
  }
}

const ownedGroups = new Set();
function reapGroups() {
  for (const pid of ownedGroups) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}
function interrupted() {
  reapGroups();
  process.exit(130);
}
function terminated() {
  reapGroups();
  process.exit(143);
}
function registerGroup(pid) {
  if (!pid) return;
  if (ownedGroups.size === 0) {
    process.on("exit", reapGroups);
    process.on("SIGINT", interrupted);
    process.on("SIGTERM", terminated);
  }
  ownedGroups.add(pid);
}
function releaseGroup(pid) {
  ownedGroups.delete(pid);
  if (ownedGroups.size === 0) {
    process.off("exit", reapGroups);
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", terminated);
  }
}

/**
 * Bounded asynchronous equivalent of runStep; owns and reaps the whole process group.
 * @param {string} command
 * @param {string[]} args
 * @param {Partial<Bound> & import("node:child_process").SpawnOptions} options
 * @returns {Promise<Exit>}
 */
export function runBoundedAsync(command, args, { timeoutMs, ...options } = {}) {
  requireBound(timeoutMs, "runBoundedAsync");
  requireArgv(command, args, options, "runBoundedAsync");
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(command, args, { ...options, detached: true });
    registerGroup(child.pid);
    const kill = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      kill();
      releaseGroup(child.pid);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ status: 124, error: "ETIMEDOUT" }), timeoutMs);
    child.once("error", (/** @type {NodeJS.ErrnoException} */ error) =>
      finish({ status: 1, error: error.code }),
    );
    child.once("exit", (status, signal) => finish({ status: status ?? 1, signal }));
  });
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {Partial<Bound> & import("node:child_process").SpawnOptions} options
 * @returns {Promise<Captured>}
 */
export function captureBoundedAsync(command, args, { timeoutMs, ...options } = {}) {
  requireBound(timeoutMs, "captureBoundedAsync");
  requireArgv(command, args, options, "captureBoundedAsync");
  return new Promise((resolve) => {
    let settled = false;
    const stdout = [];
    const stderr = [];
    const output = [];
    const child = spawn(command, args, {
      ...options,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    registerGroup(child.pid);
    child.stdout.on("data", (chunk) => {
      stdout.push(chunk);
      output.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr.push(chunk);
      output.push(chunk);
    });
    const text = (chunks) => Buffer.concat(chunks).toString("utf8").trim();
    /**
     * @param {number} status
     * @param {{ timedOut?: boolean, error?: Error }} options
     */
    const finish = (status, { timedOut = false, error } = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
      releaseGroup(child.pid);
      resolve({
        status,
        timedOut,
        error,
        stdout: text(stdout),
        stderr: text(stderr),
        output: text(output),
      });
    };
    const timer = setTimeout(() => finish(TIMEOUT_EXIT_CODE, { timedOut: true }), timeoutMs);
    child.once("error", (error) => finish(1, { error }));
    child.once("close", (status) => finish(status ?? 1));
  });
}
