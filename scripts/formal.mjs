#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { captureBoundedAsync, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const MODEL_DIR = "formal/seat-sales";
const MODEL = "SeatSales";

const TLC = {
  version: "1.7.4",
  sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
};
const TLC_URL = `https://github.com/tlaplus/tlaplus/releases/download/v${TLC.version}/tla2tools.jar`;
export const RULES = {
  BookLocksDeparture: ["NeverOversold"],
  RestoreReadsUnderLock: ["NeverOversold", "UndoTellsTheTruth"],
  LockSeatChecksDeparture: ["RemovalAsksTheRightBoat"],
  MoveLocksInOrder: ["NoDeadlockBetweenSales"],
};

function replaceOnce(config, from, to) {
  if (config.split(from).length !== 2) throw new Error(`${MODEL}.cfg has no single "${from}"`);
  return config.replace(from, to);
}

export const withoutRule = (config, rule) =>
  replaceOnce(config, `${rule} = TRUE`, `${rule} = FALSE`);
export const promising = (config, promise) =>
  `${config.slice(0, config.indexOf("INVARIANTS"))}INVARIANT ${promise}\n`;
export const withThreeWorkers = (config) =>
  replaceOnce(config, "Workers = {w1, w2}", "Workers = {w1, w2, w3}");
export function readResult(output) {
  const broken = /Invariant (\w+) is violated/.exec(output)?.[1];
  const states = /(\d+) distinct states found, 0 states left/.exec(output)?.[1];
  if (broken) return { finished: true, broken };
  if (states && output.includes("No error has been found"))
    return { finished: true, broken: null, states: Number(states) };
  return { finished: false, broken: null };
}

export function verdict({ name, expected }, result) {
  if (!result.finished) return { ok: false, line: `${name}: TLC did not finish` };
  if (result.broken === expected)
    return {
      ok: true,
      line: expected
        ? `${name}: breaks ${expected}, as it must`
        : `${name}: every promise holds in all ${result.states.toLocaleString("en-US")} states`,
    };
  return {
    ok: false,
    line: expected
      ? `${name}: expected to break ${expected}, but ${result.broken ? `broke ${result.broken}` : "nothing broke"}`
      : `${name}: BROKE ${result.broken}`,
  };
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function tlcJar() {
  const cache = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "tla");
  const jar = path.join(cache, `tla2tools-${TLC.version}.jar`);
  if (existsSync(jar) && sha256(jar) === TLC.sha256) return jar;
  mkdirSync(cache, { recursive: true });
  const partial = `${jar}.${process.pid}`;
  const got = runBounded("curl", ["-fsSL", "--retry", "3", "-o", partial, TLC_URL], {
    timeoutMs: SUBPROCESS_TIMEOUTS.toolDownload,
    stdio: "inherit",
  });
  if (got.status !== 0) throw new Error(`could not download ${TLC_URL}`);
  const found = sha256(partial);
  if (found !== TLC.sha256) {
    rmSync(partial);
    throw new Error(`${TLC_URL} has sha256 ${found}, not the pinned ${TLC.sha256}`);
  }
  renameSync(partial, jar);
  return jar;
}

async function check(jar, run, heap) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "formal-"));
  try {
    copyFileSync(path.join(MODEL_DIR, `${MODEL}.tla`), path.join(dir, `${MODEL}.tla`));
    writeFileSync(path.join(dir, `${MODEL}.cfg`), run.config);
    const unpackModulesHere = `-Djava.io.tmpdir=${dir}`;
    const skipOwnDeadlockCheck = "-deadlock";
    const { output, timedOut } = await captureBoundedAsync(
      "java",
      ["-XX:+UseSerialGC", `-Xmx${heap}`, unpackModulesHere, "-cp", jar, "tlc2.TLC"].concat([
        "-workers",
        "auto",
        skipOwnDeadlockCheck,
        "-metadir",
        path.join(dir, "states"),
        MODEL,
      ]),
      { cwd: dir, timeoutMs: SUBPROCESS_TIMEOUTS.modelCheck },
    );
    const answer = verdict(run, readResult(output));
    console.log(`${answer.ok ? "✓" : "✗"} ${answer.line}${timedOut ? " (timed out)" : ""}`);
    if (!answer.ok) console.log(output);
    return answer.ok;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const java = runBounded("java", ["-version"], {
    timeoutMs: SUBPROCESS_TIMEOUTS.processTable,
    stdio: "ignore",
  });
  if (java.status !== 0) throw new Error("pnpm formal needs Java 11 or later on the PATH");
  const jar = tlcJar();
  const config = readFileSync(path.join(MODEL_DIR, `${MODEL}.cfg`), "utf8");
  const quick = [
    { name: "two at once", config, expected: null },
    ...Object.entries(RULES).flatMap(([rule, promises]) =>
      promises.map((expected) => ({
        name: `without ${rule}`,
        config: promising(withoutRule(config, rule), expected),
        expected,
      })),
    ),
  ];
  const answers = await Promise.all(quick.map((run) => check(jar, run, "1g")));
  if (process.argv.includes("--deep"))
    answers.push(
      await check(
        jar,
        { name: "three at once", config: withThreeWorkers(config), expected: null },
        "6g",
      ),
    );
  if (!answers.every(Boolean)) process.exitCode = 1;
}

if (import.meta.main) await main();
