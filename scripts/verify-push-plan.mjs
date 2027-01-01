import { captureGrep } from "./capture-titles.mjs";
import { withinBudget } from "./e2e-affected.mjs";
import { testArgs, testPlan } from "./test-affected.mjs";

/** Specs per Playwright step: about twenty local minutes at two workers. */
export const E2E_CHUNK = 25;

/** A unit, script or guard test: no page imports one, so no browser spec can move with it. */
const UNIT_TEST = /\.test\.(?:ts|tsx|mts|mjs|js)$/;

/** A diff of only these changes no code: CI skips the unit and browser jobs for it too. */
const DOCS_ONLY = /^(?:docs\/|\.claude\/|[^/]+\.md$)|\.md$/;

/** Whether every changed file is one CI skips the unit and browser jobs for. */
export function docsOnlyDiff(changed) {
  return changed.length > 0 && changed.every((file) => DOCS_ONLY.test(file));
}

/** Files whose change can move the export-bundle snapshot; then `regen` reruns it. */
const SNAPSHOT_INPUTS = /^src\/db\/(?:schema\/|seed|export)/;

/** CI's unit shards; each runs here as its own step, so a red one names itself. */
export const UNIT_SHARDS = 6;

/** The static steps every run starts with, cheapest first. */
function staticSteps(changed) {
  const snapshot = changed.some((file) => SNAPSHOT_INPUTS.test(file));
  return [
    ...(snapshot ? [{ name: "regen", command: "pnpm", args: ["regen"], thenClean: true }] : []),
    { name: "lint", command: "pnpm", args: ["lint"] },
    { name: "typecheck", command: "pnpm", args: ["typecheck"] },
    { name: "check:repo", command: "node", args: ["scripts/check-repo.mjs"] },
    {
      name: "guards",
      command: "pnpm",
      args: ["exec", "vitest", "run", "--project", "guards", "--reporter=dot"],
    },
  ];
}

/**
 * `--quick`: static checks plus native dependency/source-reader selection, direct
 * changed leaf tests, or a full fallback for global/unknown/deleted inputs.
 * @param {{ changed: string[], selection?: { mode: string, files: string[] } | null, specs?: string[], captures?: string[] }} diff
 */
export function quickPlan({ changed, selection, specs = [], captures = [] }) {
  const steps = staticSteps(changed);
  const selected = selection ?? testPlan({ changed, readers: [] });
  if (selected.mode === "all" || selected.files.length > 0)
    steps.push({
      name: "related unit tests",
      command: "pnpm",
      args: testArgs(selected),
    });
  steps.push(...browserSteps({ specs, captures }));
  return steps;
}

/**
 * The steps for a diff. `changed` is the file list against the base, `specs` the Playwright
 * files to run, `captures` the titles of the visual captures to run (light mode only, after
 * the functional specs).
 * @param {{ changed: string[], specs: string[], captures?: string[] }} diff
 */
export function plan({ changed, specs, captures = [] }) {
  const steps = staticSteps(changed);
  if (docsOnlyDiff(changed)) return steps;
  // The whole unit suite, sharded exactly as CI's four jobs are (Aaron, 2026-10-15: "run
  // everything"). It replaced the source scans plus `vitest related`, which left every test that
  // neither read source nor imported the diff to CI. The base's red files are in it too.
  for (let shard = 1; shard <= UNIT_SHARDS; shard++) {
    steps.push({
      name: `unit tests ${shard}/${UNIT_SHARDS}`,
      command: "pnpm",
      args: [
        "exec",
        "vitest",
        "run",
        "--project",
        "!guards",
        "--reporter=dot",
        `--shard=${shard}/${UNIT_SHARDS}`,
      ],
    });
  }
  steps.push(...browserSteps({ specs, captures }));
  return steps;
}

/**
 * Shared build reuse, chunk bounds and worker policy for both verification modes.
 * @param {{ specs: string[], captures?: string[] }} browser
 */
function browserSteps({ specs, captures = [] }) {
  const steps = [];
  if (specs.length > 0 || captures.length > 0) {
    steps.push({
      name: "e2e build",
      command: "pnpm",
      args: ["e2e:build"],
      build: true,
    });
    // Chunked so a hub-route change, which selects most of the suite, stays inside each step's
    // hour (SUBPROCESS_TIMEOUTS.verifyPushStep) and prints progress between chunks.
    const chunks = [];
    for (let at = 0; at < specs.length; at += E2E_CHUNK)
      chunks.push(specs.slice(at, at + E2E_CHUNK));
    chunks.forEach((chunk, i) => {
      steps.push({
        name: chunks.length === 1 ? "e2e specs" : `e2e specs ${i + 1}/${chunks.length}`,
        command: "pnpm",
        args: ["e2e:run", ...chunk, "--reporter=line"],
        workers: true,
      });
    });
    const grep = captureGrep(captures);
    if (grep) {
      steps.push({
        name: "visual captures",
        command: "pnpm",
        args: ["e2e:run", "e2e/visual", "-g", grep, "--reporter=line"],
        workers: true,
      });
    }
  }
  return steps;
}

/**
 * The Playwright specs to run: every one the diff names, then every one it only reaches,
 * narrowest route first. There is no time budget: a spec left to CI was a red CI run nobody saw
 * coming (#2619, 2026-10-15: 30 of 129 affected specs left to CI, and one of them went red). A
 * diff of only unit tests (and docs) runs none, so it never pays for an e2e build: nothing a page
 * imports changed.
 */
export function browserSpecs({ changed, strong, reach, rank, record }) {
  const testsOnly =
    changed.length > 0 &&
    changed.every((file) => UNIT_TEST.test(file) || DOCS_ONLY.test(file)) &&
    changed.some((file) => UNIT_TEST.test(file));
  if (testsOnly) return { specs: [], reached: [], testsOnly };
  const named = [...strong.keys()].sort();
  const { run } = withinBudget(reach, rank, record, Number.POSITIVE_INFINITY);
  return { specs: [...named, ...run], reached: run, testsOnly };
}

/**
 * What this run did not run, said plainly in the output and the stamp, so "verify --push is
 * green" is never read as "every test passed here". CI runs all of it.
 * @param {{ docsOnly: boolean, testsOnly: boolean, specs: string[], allSpecs: string[], captures?: string[], quick?: boolean }} round
 */
export function notRunHere({ docsOnly, testsOnly, specs, allSpecs, captures = [], quick = false }) {
  if (quick) {
    const ran = new Set(specs.map((spec) => spec.replace(/:\d+$/, "")));
    const skipped = allSpecs.filter(
      (spec) => !/(?:^|\/)visual[^/]*\.spec\.ts$/.test(spec) && !ran.has(spec),
    );
    return [
      "unit tests outside native dependency selection and conservative source-reader contracts (quick run)",
      ...(skipped.length > 0
        ? [`${ran.size === 0 ? "all " : ""}${skipped.length} Playwright specs (quick run)`]
        : []),
      captures.length > 0
        ? `visual captures (reg-suit): the ${captures.length} own CI named red ran here in light mode; the rest, dark mode and the comparison are CI's`
        : "visual captures (reg-suit): CI only, and a difference never fails the build",
    ];
  }
  const lines = [];
  const visual = (spec) => /(?:^|\/)visual[^/]*\.spec\.ts$/.test(spec);
  // A smoke pick is `file:line`; its file counts as run, though only that test of it ran.
  const ran = new Set(specs.map((spec) => spec.replace(/:\d+$/, "")));
  const skipped = allSpecs.filter((spec) => !visual(spec) && !ran.has(spec));
  if (skipped.length > 0) {
    lines.push(
      testsOnly || docsOnly
        ? `all ${skipped.length} Playwright specs (no page code changed)`
        : `${skipped.length} Playwright specs the diff neither names nor reaches`,
    );
  }
  lines.push(
    captures.length > 0
      ? `visual captures (reg-suit): the ${captures.length} the diff names ran here in light mode; the rest, dark mode and the comparison are CI's, and a difference never fails the build`
      : "visual captures (reg-suit): CI only, and a difference never fails the build",
  );
  return lines;
}
