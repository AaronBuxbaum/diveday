import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * **The weekly benchmark warns when a diver or staff page gets slower**.
 *
 * `benchmarks/routes.spec.ts` writes one file per route to
 * `benchmark-results/routes/`. This compares the cold document load and the
 * uncached client navigation of each with the median of the last
 * {@link KEEP} weekly runs, and names every one more than {@link RATIO} times
 * slower. With `--fail` (the scheduled run) a regression fails the job; on a
 * pull request it is a warning. With `--record` this run joins the history,
 * which the workflow carries from one scheduled run to the next as an
 * artifact.
 *
 * A route needs {@link MIN_RUNS} earlier runs before it is judged, so a new
 * route, or a history lost to artifact expiry, starts quiet rather than red.
 */

export const KEEP = 8;
export const RATIO = 1.3;
export const MIN_RUNS = 3;
/** The two timings the throttled phone profile makes worth comparing week to week. */
export const WATCHED = ["cold-document", "uncached-navigation"];

/** `{ route: { mode: elapsedMs } }` from the route files one run wrote. */
export function runFrom(routeFiles) {
  const run = {};
  for (const { name, samples } of routeFiles) {
    for (const sample of samples ?? []) {
      if (!WATCHED.includes(sample.mode) || !Number.isFinite(sample.elapsedMs)) continue;
      run[name] ??= {};
      run[name][sample.mode] = Math.round(sample.elapsedMs);
    }
  }
  return run;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Every watched timing in `run` more than RATIO times its history's median. */
export function regressions(history, run) {
  const found = [];
  for (const [route, modes] of Object.entries(run)) {
    for (const [mode, ms] of Object.entries(modes)) {
      const earlier = history
        .map((entry) => entry.run?.[route]?.[mode])
        .filter((value) => Number.isFinite(value));
      if (earlier.length < MIN_RUNS) continue;
      const baseline = median(earlier);
      if (ms > baseline * RATIO) found.push({ route, mode, ms, baseline });
    }
  }
  return found;
}

/** The history with this run added, oldest dropped past KEEP. */
export function withRun(history, run, at) {
  return [...history, { at, run }].slice(-KEEP);
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function main(argv) {
  const flag = (name, fallback) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : fallback;
  };
  const currentDir = flag("--current", "benchmark-results/routes");
  const historyFile = flag("--history", "perf-history/history.json");
  const files = await readdir(currentDir).catch(() => []);
  const routeFiles = [];
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    routeFiles.push({
      name: file.replace(/\.json$/, ""),
      ...(await readJson(path.join(currentDir, file), {})),
    });
  }
  const run = runFrom(routeFiles);
  if (Object.keys(run).length === 0) {
    console.error(`perf-regression: no route results in ${currentDir}.`);
    return 1;
  }
  const history = await readJson(historyFile, []);
  const found = regressions(Array.isArray(history) ? history : [], run);
  for (const { route, mode, ms, baseline } of found) {
    const line = `${route} ${mode}: ${ms} ms against a median of ${Math.round(baseline)} ms over the last ${KEEP} weekly runs`;
    console.log(argv.includes("--fail") ? `::error::${line}` : `::warning::${line}`);
  }
  if (argv.includes("--record")) {
    await mkdir(path.dirname(historyFile), { recursive: true });
    const next = withRun(Array.isArray(history) ? history : [], run, new Date().toISOString());
    await writeFile(historyFile, `${JSON.stringify(next, null, 2)}\n`);
  }
  console.log(
    `perf-regression: ${Object.keys(run).length} route(s), ${found.length} slower than ${RATIO}x their median.`,
  );
  return found.length > 0 && argv.includes("--fail") ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
