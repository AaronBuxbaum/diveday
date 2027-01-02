#!/usr/bin/env node
/**
 * `pnpm dev`'s supervisor: it runs `next dev`, restarts it inside a memory budget derived from
 * the real cgroup ceiling (Turbopack's native allocations are bounded by no Node flag), and
 * warms `/status` so "Ready" means the server can answer. Child output passes through; this
 * script's own lines carry the `dev:` prefix.
 *
 *   node scripts/dev-server.mjs [--port 3000] [any other `next dev` flag]
 *
 * `DIVEDAY_DEV_MEMORY_BUDGET_MB` overrides the budget; `0` leaves a plain `next dev`.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * How often the supervisor reads the server's memory, in ms. Memory can climb over a gigabyte
 * between two five-second samples while idle, so a slower poll hands every restart to the hard
 * limit.
 */
const POLL_MS = 2_000;

/**
 * Consecutive over-budget samples before an idle restart. {@link IDLE_MS}, not this, keeps a
 * transient render spike from triggering one.
 */
const OVER_BUDGET_SAMPLES = 2;

/** Where the budget sits inside the ceiling, and the headroom it must leave. */
const BUDGET_FRACTION = 0.6;
const HEADROOM_BYTES = 3072 * 1024 * 1024;
const MIN_BUDGET_BYTES = 1024 * 1024 * 1024;

/**
 * The share of the ceiling at which a restart stops waiting for a quiet moment and interrupts
 * a running request. A routine multi-page screenshot run climbs well past the budget, so the
 * budget alone would restart underneath the browser.
 */
const HARD_LIMIT_FRACTION = 0.8;

/** How long without a request logged before the server counts as idle. */
const IDLE_MS = 4_000;

/** Next's per-request log line, which is the only in-flight signal there is. */
const REQUEST_LOG = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/\S*\s+\d{3}\b/;

/**
 * Reassemble a stream's `data` chunks into whole lines: Node splits wherever the pipe filled,
 * so a banner can arrive as two chunks and match nothing. `flush` returns the unterminated
 * tail, which on a dying child is the reason it died.
 */
export function lineSplitter() {
  let rest = "";
  return {
    push(chunk) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      return lines;
    },
    flush() {
      const last = rest;
      rest = "";
      return last ? [last] : [];
    },
  };
}

/** How long to wait for `/status` after a start before giving up on warming. */
const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 1_000;

/**
 * Next's generated route types. A server that dies mid-write leaves them half-finished, and
 * they then fail every later command that type-checks with errors in files nobody wrote; they
 * are dropped after any unclean exit and Next regenerates them.
 */
const GENERATED_TYPES_DIR = ".next/dev/types";

/** How long a child gets to exit on SIGTERM before it is killed outright. */
const SIGTERM_GRACE_MS = 5_000;

/**
 * How long `next dev` waits for its `next-server` child after a SIGTERM before it SIGKILLs it
 * (`NEXT_EXIT_TIMEOUT_MS`; Next's default of 100 ms is too short for Turbopack's `onExit`).
 * Above {@link SIGTERM_GRACE_MS} so the only kill is ours.
 */
const NEXT_EXIT_TIMEOUT_MS = 10_000;

/**
 * A `next-server` killed mid-compile can leave Turbopack state under `.next/dev` that answers
 * a route 404 before any page code runs, and the state survives a stop and start. The supervisor
 * writes {@link DEV_STATE_IN_USE_MARKER} as it starts a child and removes it only when the
 * child exits by itself; a marker found at the next start means everything in `.next/dev`
 * except Next's logs is removed first.
 */
export const DEV_STATE_DIR = ".next/dev";
export const DEV_STATE_IN_USE_MARKER = ".next/dev/diveday-server-running";
const DEV_STATE_KEPT = new Set(["logs"]);

/** Never abandoned while a live process holds Next's dev lock. */
export function devStateIsAbandoned({ markerPresent, lockHolderAlive }) {
  return markerPresent && !lockHolderAlive;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists and belongs to someone else, which still means alive.
    return error?.code === "EPERM";
  }
}

/**
 * Remove the dev state a killed server left in `root`, if it left any.
 * Returns whether anything was discarded.
 */
export function discardAbandonedDevState(root, { alive = isAlive } = {}) {
  const marker = path.join(root, DEV_STATE_IN_USE_MARKER);
  if (!existsSync(marker)) return false;
  let lockPid = null;
  try {
    lockPid = devLockPid(readFileSync(path.join(root, DEV_STATE_DIR, "lock"), "utf8"));
  } catch {
    // No lock file is no holder.
  }
  const lockHolderAlive = lockPid !== null && alive(lockPid);
  if (!devStateIsAbandoned({ markerPresent: true, lockHolderAlive })) return false;
  const dir = path.join(root, DEV_STATE_DIR);
  for (const entry of readdirSync(dir)) {
    if (DEV_STATE_KEPT.has(entry)) continue;
    rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
  return true;
}

/** Say that a child is about to own `.next/dev`. */
export function markDevStateInUse(root) {
  mkdirSync(path.join(root, DEV_STATE_DIR), { recursive: true });
  writeFileSync(path.join(root, DEV_STATE_IN_USE_MARKER), `${process.pid}\n`);
}

/** Say that the child owning `.next/dev` exited by itself. */
export function markDevStateClean(root) {
  rmSync(path.join(root, DEV_STATE_IN_USE_MARKER), { force: true });
}

/** How long a restart waits for the old process group to be gone. */
const GROUP_EXIT_WAIT_MS = 15_000;

/**
 * Resolve once no process is left in group `pgid`, or after `timeoutMs`: a killed
 * `next-server` outlives `next dev`'s exit, and a child started inside that window shares
 * `.next/dev` with it.
 */
async function waitForGroupExit(pgid, timeoutMs = GROUP_EXIT_WAIT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(-pgid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * How long a child must have run for its death to count as a crash worth restarting rather
 * than a startup that failed, which would only die the same way again.
 */
const HEALTHY_RUN_MS = 20_000;

/** Consecutive too-fast exits before the supervisor stops trying. */
const MAX_FAST_EXITS = 3;

/**
 * Consecutive restarts that never got the server under budget before the supervisor concludes
 * the budget is unreachable (a small machine's floor sits below the server's resting size) and
 * stops restarting. Futility is judged on the interval between restarts, not on dips under the
 * line: a freshly booted server is always briefly under any budget.
 */
const MAX_FUTILE_RESTARTS = 3;

/** How soon after the last budget restart another one counts as futile. */
const FUTILE_WINDOW_MS = 60_000;

/** The running count of futile restarts after one more (`null` ms for no previous restart). */
export function countFutileRestart(previous, msSinceLastRestart) {
  const soonAfterTheLast = msSinceLastRestart !== null && msSinceLastRestart < FUTILE_WINDOW_MS;
  return soonAfterTheLast ? previous + 1 : 0;
}

/** Whether that many futile restarts in a row means the budget is unreachable. */
export function budgetIsUnreachable(futileRestarts) {
  return futileRestarts >= MAX_FUTILE_RESTARTS;
}

/**
 * What the hard-limit branch does with one reading: `"under"` the mark, `"restart"` because
 * restarting can bring the cgroup back under it, or `"elsewhere"` because the pressure is
 * other processes' (a restart frees at most this tree's RSS).
 */
export function hardLimitVerdict({ pressure, hardLimit, ownRss }) {
  if (!hardLimit || pressure < hardLimit) return "under";
  return pressure - ownRss < hardLimit ? "restart" : "elsewhere";
}

/** Output that means "this will fail identically next time"; the lock is per checkout, not per port. */
const FATAL_OUTPUT = /Another next dev server is already running/i;

const MB = 1024 * 1024;

/** Anything at or above this is a "no limit" sentinel, not a ceiling. */
const UNLIMITED_FLOOR = 2 ** 62;

export function formatMb(bytes) {
  return `${Math.round(bytes / MB)} MB`;
}

/**
 * The memory cgroup's limit in bytes, or `null` when there isn't one. Reads both cgroup
 * generations (nested v1 in agent containers, v2 on a host): the `os.totalmem()` fallback is
 * the host's memory, always larger than the limit that kills.
 */
export function cgroupMemoryLimitBytes(readFile) {
  const read = (file) => {
    try {
      return readFile(file, "utf8");
    } catch {
      return null;
    }
  };

  const limits = [];

  const unified = /^0::(.*)$/m.exec(read("/proc/self/cgroup") ?? "");
  if (unified) {
    for (const file of [
      `/sys/fs/cgroup${unified[1] === "/" ? "" : unified[1]}/memory.max`,
      "/sys/fs/cgroup/memory.max",
    ]) {
      const raw = read(file)?.trim();
      if (raw && raw !== "max") limits.push(Number(raw));
    }
  }

  // v1 spells "no limit" as a number near 2^63.
  const v1 = /^\d+:[^:]*\bmemory\b[^:]*:(.*)$/m.exec(read("/proc/self/cgroup") ?? "");
  if (v1) {
    const raw = read(`/sys/fs/cgroup/memory${v1[1]}/memory.limit_in_bytes`)?.trim();
    if (raw) limits.push(Number(raw));
  }

  const usable = limits.filter(
    (value) => Number.isFinite(value) && value > 0 && value < UNLIMITED_FLOOR,
  );
  return usable.length ? Math.min(...usable) : null;
}

/**
 * Anonymous (unreclaimable) memory charged to this whole cgroup, or `null`: the kill is
 * decided on the cgroup total, not on the dev server's tree. Never `memory.usage_in_bytes` /
 * `memory.current`, which include page cache the kernel reclaims on demand.
 */
export function cgroupAnonBytes(readFile) {
  const read = (file) => {
    try {
      return readFile(file, "utf8");
    } catch {
      return null;
    }
  };
  const cgroups = read("/proc/self/cgroup") ?? "";

  const v1 = /^\d+:[^:]*\bmemory\b[^:]*:(.*)$/m.exec(cgroups);
  if (v1) {
    // `total_rss` includes descendant cgroups; `rss` would count only this level.
    const match = /^total_rss (\d+)$/m.exec(
      read(`/sys/fs/cgroup/memory${v1[1]}/memory.stat`) ?? "",
    );
    if (match) return Number(match[1]);
  }

  const unified = /^0::(.*)$/m.exec(cgroups);
  if (unified) {
    for (const file of [
      `/sys/fs/cgroup${unified[1] === "/" ? "" : unified[1]}/memory.stat`,
      "/sys/fs/cgroup/memory.stat",
    ]) {
      const match = /^anon (\d+)$/m.exec(read(file) ?? "");
      if (match) return Number(match[1]);
    }
  }
  return null;
}

/** The smallest memory ceiling that applies: a cgroup limit can exceed a small host's memory. */
export function memoryCeilingBytes({ readFile = readFileSync, totalmem = os.totalmem } = {}) {
  const candidates = [cgroupMemoryLimitBytes(readFile), totalmem()].filter(
    /** @returns {value is number} */
    (value) => value !== null && Number.isFinite(value) && value > 0,
  );
  return candidates.length ? Math.min(...candidates) : null;
}

/**
 * The budget, in bytes, or `null` for "do not supervise": {@link BUDGET_FRACTION} of the
 * ceiling or {@link HEADROOM_BYTES} short of it, whichever is lower, since one render
 * allocates about 3 GB transiently.
 * @param {number | null} ceilingBytes
 * @param {{ overrideMb?: string | number | null }} options
 */
export function memoryBudgetBytes(ceilingBytes, { overrideMb } = {}) {
  if (overrideMb !== undefined && overrideMb !== null && overrideMb !== "") {
    const mb = Number(overrideMb);
    if (!Number.isFinite(mb) || mb < 0) return undefined;
    return mb === 0 ? null : mb * MB;
  }
  if (!ceilingBytes) return null;
  return Math.max(
    MIN_BUDGET_BYTES,
    Math.min(ceilingBytes * BUDGET_FRACTION, ceilingBytes - HEADROOM_BYTES),
  );
}

/** The point at which a restart stops waiting for quiet, or `null`; never below the budget. */
export function hardLimitBytes(ceilingBytes, budgetBytes) {
  if (!ceilingBytes || !budgetBytes) return null;
  return Math.min(ceilingBytes, Math.max(budgetBytes, ceilingBytes * HARD_LIMIT_FRACTION));
}

/** `ps` rows as `{ pid, ppid, rssBytes }`. */
export function parseProcessRows(raw) {
  const rows = [];
  for (const line of raw.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (match) {
      rows.push({
        pid: Number(match[1]),
        ppid: Number(match[2]),
        rssBytes: Number(match[3]) * 1024,
      });
    }
  }
  return rows;
}

/** `rootPid` and every process descending from it. */
export function treePids(rows, rootPid) {
  const children = new Map();
  for (const row of rows) {
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row);
  }
  const seen = new Set([rootPid]);
  const queue = [rootPid];
  while (queue.length) {
    for (const child of children.get(queue.shift()) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      queue.push(child.pid);
    }
  }
  return seen;
}

/** Resident memory of `rootPid` and every descendant, in bytes. */
export function treeRssBytes(rows, rootPid) {
  const pids = treePids(rows, rootPid);
  let total = 0;
  for (const row of rows) {
    if (pids.has(row.pid)) total += row.rssBytes;
  }
  return total;
}

/**
 * The pid Next recorded in its dev lockfile, or `null`. A second `pnpm dev` prints `✓ Ready`
 * before it hits the lock and refuses, so only the lock says whose server answers the probe.
 */
export function devLockPid(contents) {
  try {
    const pid = JSON.parse(contents).pid;
    return Number.isInteger(pid) ? pid : null;
  } catch {
    return null;
  }
}

/** The port `next dev` was asked for. */
export function portFromArgs(argv, fallback = 3000) {
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--port" || argv[index] === "-p") {
      const value = Number(argv[index + 1]);
      if (Number.isInteger(value)) return value;
    }
    const inline = /^--port=(\d+)$/.exec(argv[index]);
    if (inline) return Number(inline[1]);
  }
  return fallback;
}

/** The port Next actually bound, read off its banner. */
export function localPortFromLine(line) {
  const match = /-\s*Local:\s*https?:\/\/[^\s:]+:(\d+)/.exec(line);
  return match ? Number(match[1]) : null;
}

/**
 * The port Next drifted to, as `{ requested, chosen }`, or `null`. Read off Next's "Port N is
 * in use" line, not the banner, which the already-running refusal also prints.
 */
export function portInUseFromLine(line) {
  const match = /Port\s+(\d+)\s+is in use[^.]*?using available port\s+(\d+)/i.exec(line);
  return match ? { requested: Number(match[1]), chosen: Number(match[2]) } : null;
}

/** Remove Next's generated route types; they are rebuilt on the next compile. */
function dropGeneratedTypes() {
  try {
    rmSync(path.join(ROOT, GENERATED_TYPES_DIR), { recursive: true, force: true });
  } catch {
    // Best effort: a stale type file is a worse morning, never a reason to fail.
  }
}

function say(message) {
  process.stdout.write(`dev: ${message}\n`);
}

function processRows() {
  try {
    const raw = readBounded("ps", ["-eo", "pid=,ppid=,rss="], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeoutMs: SUBPROCESS_TIMEOUTS.processTable,
    });
    return parseProcessRows(raw);
  } catch {
    // A failing `ps` must not take the dev server down; no sample counts as under budget.
    return null;
  }
}

/** Whether the dev server answering now is the child we started; `true` with no lockfile to consult. */
function answeringServerIsOurs(childPid) {
  for (const file of [".next/dev/lock", ".next/lock"]) {
    let contents;
    try {
      contents = readFileSync(path.join(ROOT, file), "utf8");
    } catch {
      continue;
    }
    const pid = devLockPid(contents);
    if (!pid) continue;
    const rows = processRows();
    if (!rows) return true;
    return treePids(rows, childPid).has(pid);
  }
  return true;
}

async function warm(currentPort, childPid, signal) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < READY_TIMEOUT_MS) {
    if (signal.aborted) return;
    // Re-read each attempt: Next may not have printed its bound port yet.
    const port = currentPort();
    try {
      const response = await fetch(`http://127.0.0.1:${port}/status`, {
        signal: AbortSignal.timeout(READY_TIMEOUT_MS),
      });
      if (response.ok && answeringServerIsOurs(childPid)) {
        say(
          `serving http://localhost:${port} — warmed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
        );
        return;
      }
    } catch {
      // Not up yet, or still compiling. Fall through to the next attempt.
    }
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
  }
  say(
    `still not answering on http://localhost:${currentPort()} after ${READY_TIMEOUT_MS / 1000}s — the log above is the only account of why`,
  );
}

/**
 * Local-development environment defaults, applied here so every way of starting the app gets
 * them. Each is `??=`, so naming one on the command line wins.
 */
export function applyDevDefaults(env = process.env) {
  env.DIVEDAY_RATE_LIMIT_DISABLED ??= "1";
  // The Sentry DSN is compiled in; empty keeps local errors out of the production project.
  env.NEXT_PUBLIC_SENTRY_DSN ??= "";
  // Open-Meteo is fetched on the render path, and a sandbox with no egress would add seconds to every render.
  env.DIVEDAY_DISABLE_EXTERNAL_HTTP ??= "1";
  env.NEXT_TELEMETRY_DISABLED ??= "1";
  env.NEXT_EXIT_TIMEOUT_MS ??= String(NEXT_EXIT_TIMEOUT_MS);
}

/** The database this server will open, as a printable phrase: the host, never a credential. */
export function databaseDescription(env = process.env) {
  if (env.DATABASE_URL) {
    let host = "a configured host";
    try {
      host = new URL(env.DATABASE_URL).host;
    } catch {}
    return `postgres at ${host} (DATABASE_URL is set — this is not the embedded local database)`;
  }
  const dir = env.PGLITE_DATA_DIR ?? ".pglite";
  return dir === "memory" ? "PGlite, in memory" : `PGlite in ${dir}`;
}

/** @param {{ pid?: number }} child */
function signalGroup({ pid }, signal) {
  if (pid === undefined) throw new Error("the dev server never got a process id");
  process.kill(-pid, signal);
}

async function main(argv = process.argv.slice(2)) {
  applyDevDefaults();
  const ceiling = memoryCeilingBytes();
  const budget = memoryBudgetBytes(ceiling, {
    overrideMb: process.env.DIVEDAY_DEV_MEMORY_BUDGET_MB,
  });
  if (budget === undefined) {
    process.stderr.write(
      `dev: DIVEDAY_DEV_MEMORY_BUDGET_MB must be a non-negative number, got ${JSON.stringify(process.env.DIVEDAY_DEV_MEMORY_BUDGET_MB)}\n`,
    );
    process.exitCode = 1;
    return;
  }

  const requestedPort = portFromArgs(argv);
  const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");

  const hardLimit = hardLimitBytes(ceiling, budget);

  say(`database: ${databaseDescription()}`);
  if (budget) {
    say(
      `memory budget ${formatMb(budget)} of ${formatMb(ceiling)} — restarted once idle above that${hardLimit ? `, or straight away above ${formatMb(hardLimit)}` : ""}`,
    );
  } else {
    say("memory supervision off — the server will grow until something else stops it");
  }

  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  let stopping = false;
  /** @type {Promise<void>} */
  let warming = Promise.resolve();
  let fastExits = 0;
  // Each is cleared to null when restarting proves futile (MAX_FUTILE_RESTARTS).
  let activeBudget = budget;
  let futileRestarts = 0;
  let lastBudgetRestartAt = 0;
  let activeHardLimit = hardLimit;
  let futileHardRestarts = 0;
  let lastHardRestartAt = 0;
  let saidPressureIsElsewhere = false;

  const killTree = (signal) => {
    if (!child) return;
    try {
      // The child is its own process group, so one signal reaches `next-server` too.
      signalGroup(child, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {
        // Already gone.
      }
    }
  };

  const startOnceGone = (pgid) => {
    void waitForGroupExit(pgid).then(() => {
      if (!stopping) start();
    });
  };

  const start = () => {
    let overBudget = 0;
    let port = requestedPort;
    let fatal = false;
    let lastRss = 0;
    const startedAt = Date.now();
    let lastRequestAt = 0;

    try {
      if (discardAbandonedDevState(ROOT)) {
        say(
          "the last dev server in this checkout was killed rather than stopped, so its build state in .next/dev was thrown away — a killed compile can leave routes answering 404 until a clean build. This start compiles cold.",
        );
      }
      markDevStateInUse(ROOT);
    } catch {
      // Best effort: a cache question never stops a start.
    }

    const started = spawn(process.execPath, [nextBin, "dev", ...argv], {
      cwd: ROOT,
      detached: true,
      stdio: ["inherit", "pipe", "pipe"],
    });
    child = started;

    const readLine = (line) => {
      if (FATAL_OUTPUT.test(line)) fatal = true;
      if (REQUEST_LOG.test(line)) lastRequestAt = Date.now();
      const drift = portInUseFromLine(line);
      if (drift) {
        say(
          `port ${drift.requested} belongs to another process, so Next took ${drift.chosen} — read ${drift.chosen}, and whatever still answers on ${drift.requested} is not this server`,
        );
      }
      const found = localPortFromLine(line);
      if (found) port = found;
    };
    const stdoutLines = lineSplitter();
    const stderrLines = lineSplitter();
    const pipe = (chunk, stream, splitter) => {
      stream.write(chunk);
      for (const line of splitter.push(chunk.toString())) readLine(line);
    };
    started.stdout.on("data", (chunk) => pipe(chunk, process.stdout, stdoutLines));
    started.stderr.on("data", (chunk) => pipe(chunk, process.stderr, stderrLines));

    const warmController = new AbortController();
    warming = warm(() => port, started.pid, warmController.signal);

    const poll = budget
      ? setInterval(() => {
          if (stopping) return;
          const rows = processRows();
          if (!rows) return;
          const rss = treeRssBytes(rows, started.pid);
          lastRss = rss;
          if (!activeBudget) return;

          // Cgroup-wide: the server's own tree can be under budget while a test run beside it fills the container.
          const pressure = cgroupAnonBytes(readFileSync) ?? rss;
          const verdict = hardLimitVerdict({ pressure, hardLimit: activeHardLimit, ownRss: rss });
          if (verdict === "under") saidPressureIsElsewhere = false;
          if (verdict === "elsewhere") {
            if (!saidPressureIsElsewhere) {
              saidPressureIsElsewhere = true;
              say(
                `not restarting: ${formatMb(pressure)} of anonymous memory against a ${formatMb(activeHardLimit)} mark, but only ${formatMb(rss)} of it is this server and ${formatMb(pressure - rss)} is something else in this session. A restart cannot bring that under the mark, so the server keeps running; if the kernel acts, it picks the largest process.`,
              );
            }
          } else if (verdict === "restart") {
            futileHardRestarts = countFutileRestart(
              futileHardRestarts,
              lastHardRestartAt > 0 ? Date.now() - lastHardRestartAt : null,
            );
            lastHardRestartAt = Date.now();
            if (budgetIsUnreachable(futileHardRestarts)) {
              say(
                `giving up on the ${formatMb(activeHardLimit)} mark: ${MAX_FUTILE_RESTARTS} restarts in a row came straight back above it (${formatMb(pressure)} now, ${formatMb(rss)} of it this server), so restarting is not what brings it down. The server keeps running without the hard limit; the idle budget still applies.`,
              );
              activeHardLimit = null;
            } else {
              const busy = Date.now() - lastRequestAt < IDLE_MS;
              const elsewhere = pressure - rss;
              say(
                `restarting now: ${formatMb(pressure)} of anonymous memory against a ${formatMb(activeHardLimit)} mark, past which the kernel kills the largest process outright — ${formatMb(rss)} of it this server${elsewhere > 256 * MB ? `, ${formatMb(elsewhere)} something else in this session` : ""}. ${busy ? "Whatever request was in flight is lost — that is the trade, and the alternative is losing the server with no message at all." : "Nothing was in flight."} The next page is a warm compile.`,
              );
              warmController.abort();
              restart();
              return;
            }
          }

          if (rss < activeBudget) {
            overBudget = 0;
            return;
          }
          overBudget += 1;
          if (overBudget < OVER_BUDGET_SAMPLES) {
            say(`${formatMb(rss)} — over the ${formatMb(activeBudget)} budget`);
            return;
          }
          // Over budget but still working: hold; the hard limit above stops that becoming a crash.
          if (Date.now() - lastRequestAt < IDLE_MS) return;
          futileRestarts = countFutileRestart(
            futileRestarts,
            lastBudgetRestartAt > 0 ? Date.now() - lastBudgetRestartAt : null,
          );
          lastBudgetRestartAt = Date.now();
          if (budgetIsUnreachable(futileRestarts)) {
            activeBudget = null;
            say(
              `giving up on the ${formatMb(budget)} budget: ${MAX_FUTILE_RESTARTS} restarts in a row came back above it, so it is below what this app needs at rest (${formatMb(rss)} here) and no restart can meet it. Supervision is off for this session — the server keeps running, unwatched. Raise DIVEDAY_DEV_MEMORY_BUDGET_MB, or take this as the machine being too small for this dev server.`,
            );
            return;
          }
          say(
            `restarting: idle, holding ${formatMb(rss)} against a ${formatMb(activeBudget)} budget. Next's dev server never unloads a route it has served and would be killed by the kernel instead; the filesystem cache survives this, so the next page is a warm compile. Nothing you were doing caused it.`,
          );
          warmController.abort();
          restart();
        }, POLL_MS)
      : undefined;

    const restart = () => {
      if (stopping) return;
      clearInterval(poll);
      started.removeAllListeners("exit");
      let killedOutright = false;
      const forced = setTimeout(() => {
        try {
          killedOutright = true;
          signalGroup(started, "SIGKILL");
          // The in-use marker stays, so the next start discards the rest.
          dropGeneratedTypes();
        } catch {
          // Already gone.
        }
      }, SIGTERM_GRACE_MS);
      started.on("exit", () => {
        clearTimeout(forced);
        // Out inside the grace period: Turbopack shut itself down, so its state is sound.
        if (!killedOutright) markDevStateClean(ROOT);
        if (!stopping) startOnceGone(started.pid);
      });
      try {
        signalGroup(started, "SIGTERM");
      } catch {
        clearTimeout(forced);
        if (!stopping) startOnceGone(started.pid);
      }
    };

    started.on("exit", (code, signal) => {
      clearInterval(poll);
      warmController.abort();
      for (const line of [...stdoutLines.flush(), ...stderrLines.flush()]) readLine(line);
      if (stopping) {
        // Out before stop()'s SIGKILL, so this child shut down by itself.
        markDevStateClean(ROOT);
        return;
      }

      // Any unrequested exit is a failure, including code 0: when the kernel kills
      // `next-server`, the bin above it shuts down tidily.
      const ranMs = Date.now() - startedAt;
      const how = signal ? `on ${signal}` : `with code ${code}`;
      const held = lastRss ? ` It was holding ${formatMb(lastRss)} when it went.` : "";

      if (fatal) {
        say(`next dev refused to start (${how}) — the reason is in its own message above`);
        process.exitCode = code ?? 1;
        return;
      }

      dropGeneratedTypes();

      if (ranMs >= HEALTHY_RUN_MS) {
        fastExits = 0;
        say(
          `the dev server died ${how} after ${Math.round(ranMs / 1000)}s of running.${held} Next prints nothing when the kernel takes it for memory, and that is far and away the usual cause. Restarting — nothing you were doing caused it.`,
        );
        startOnceGone(started.pid);
        return;
      }

      fastExits += 1;
      if (fastExits < MAX_FAST_EXITS) {
        say(`next dev exited ${how} after ${Math.round(ranMs / 1000)}s — retrying`);
        startOnceGone(started.pid);
        return;
      }
      say(
        `next dev exited ${how} ${MAX_FAST_EXITS} times without staying up — that is a startup failure rather than memory, and its own output above is the reason`,
      );
      process.exitCode = code ?? 1;
    });
  };

  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    killTree("SIGTERM");
    setTimeout(() => {
      killTree("SIGKILL");
      process.exit(signal === "SIGINT" ? 130 : 143);
    }, SIGTERM_GRACE_MS).unref();
  };

  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("exit", () => killTree("SIGKILL"));

  start();
  await warming;
}

// `process.argv[1]` is undefined under `node -e`, where `pathToFileURL` throws.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
