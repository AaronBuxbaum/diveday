import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ModuleDiagnostic, Reporter, TestRunEndReason } from "vitest/node";
import { readEnv } from "../lib/platform/env";

/**
 * Records how long each test file took, so the shard sequencer can deal by
 * measured cost rather than by a source estimate (src/test/shard-sequencer.ts).
 *
 * Off unless `DIVEDAY_TEST_DURATIONS_OUT` names a file; CI's unit shards set it
 * and upload the result. Added *beside* the run's real reporter
 * (`--reporter=dot --reporter=./src/test/duration-reporter.ts`), never instead
 * of it.
 *
 * When it is on it also prints the same map as **one log line**, after
 * {@link DURATIONS_LOG_MARKER}. The artifact alone was not enough: downloading
 * one follows a redirect to GitHub's blob storage, which a cloud agent session's
 * egress policy refuses, so the committed durations file sat unrefreshable.
 * A job's log text is readable where the artifact is not (the
 * GitHub MCP server's `get_job_logs`), and `scripts/merge-test-durations.mjs`
 * reads either form.
 *
 * A file's weight is its whole wall cost in its fork — environment setup,
 * harness preparation, import and collection, setup files, then every test and
 * hook — because that is what a shard waits for. The test bodies alone (what
 * Vitest's JSON reporter measures) miss the import cost that dominates many
 * small files.
 */
export const DURATIONS_OUT_ENV = "DIVEDAY_TEST_DURATIONS_OUT";

/**
 * Prefixes the log line. `scripts/merge-test-durations.mjs` matches the same
 * string (`duration-reporter.test.ts` pins that the two agree).
 */
export const DURATIONS_LOG_MARKER = "diveday-test-durations:";

/** The one line a shard's log carries: the marker, then the compact map. */
export function durationsLogLine(durations: Record<string, number>): string {
  return `${DURATIONS_LOG_MARKER} ${JSON.stringify(durations)}`;
}

/** The parts of a file's diagnostic that add up to its wall cost. */
export type CostParts = Pick<
  ModuleDiagnostic,
  "environmentSetupDuration" | "prepareDuration" | "collectDuration" | "setupDuration" | "duration"
>;

/** The whole wall cost of one test file, in milliseconds. */
export function moduleCost(diagnostic: CostParts): number {
  return (
    diagnostic.environmentSetupDuration +
    diagnostic.prepareDuration +
    diagnostic.collectDuration +
    diagnostic.setupDuration +
    diagnostic.duration
  );
}

/** Repo-relative POSIX path → rounded milliseconds, sorted by path. */
export function collectDurations(
  modules: readonly { moduleId: string; cost: number }[],
  root: string,
): Record<string, number> {
  const entries = modules
    .filter(({ cost }) => Number.isFinite(cost) && cost >= 0)
    .map(({ moduleId, cost }): [string, number] => [
      path.relative(root, moduleId).split(path.sep).join("/"),
      Math.round(cost),
    ])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

type MeasuredRun = {
  config: { coverage: { enabled: boolean }; shard?: { index: number; count: number } };
};

type MeasuredModule = {
  moduleId: string;
  project: { config: { root: string } };
  diagnostic(): CostParts;
};

export default class DurationReporter implements Reporter {
  private context?: MeasuredRun;
  onInit(context: MeasuredRun): void {
    this.context = context;
  }
  onTestRunEnd(
    testModules: ReadonlyArray<MeasuredModule>,
    errors: ReadonlyArray<unknown> = [],
    reason: TestRunEndReason = "passed",
  ): void {
    const out = readEnv(DURATIONS_OUT_ENV);
    if (!out || testModules.length === 0) return;
    const root = testModules[0].project.config.root;
    const durations = collectDurations(
      testModules.map((module) => ({
        moduleId: module.moduleId,
        cost: moduleCost(module.diagnostic()),
      })),
      root,
    );
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    const metadata = {
      sha: readEnv("GITHUB_SHA") ?? "local",
      runId: readEnv("GITHUB_RUN_ID") ?? "local",
      runner: `${process.platform}-${process.arch}-${readEnv("ImageOS") ?? (readEnv("CI") ? "self-hosted" : "local")}`,
      nodeMajor: Number(process.versions.node.split(".")[0]),
      coverage: this.context?.config.coverage.enabled ?? false,
      shard: this.context?.config.shard?.index ?? 1,
      shards: this.context?.config.shard?.count ?? 1,
      files: testModules.length,
      createdAt: new Date().toISOString(),
      templateCacheHit: readEnv("DIVEDAY_TEMPLATE_CACHE_HIT") === "true",
      success: reason === "passed" && errors.length === 0,
    };
    const phases = Object.fromEntries(
      testModules.map((module) => [path.relative(root, module.moduleId), module.diagnostic()]),
    );
    writeFileSync(out, `${JSON.stringify({ version: 2, metadata, durations, phases }, null, 2)}\n`);
    const totals = testModules.reduce(
      (sum, module) => {
        const d = module.diagnostic();
        return {
          setup: sum.setup + d.environmentSetupDuration + d.prepareDuration + d.setupDuration,
          imports: sum.imports + d.collectDuration,
          body: sum.body + d.duration,
        };
      },
      { setup: 0, imports: 0, body: 0 },
    );
    const summary = `### Unit duration profile\n\n${metadata.runner}, Node ${metadata.nodeMajor}, coverage ${metadata.coverage}; SHA ${metadata.sha}; template cache hit ${metadata.templateCacheHit}.\n\n${Object.keys(durations).length} files; aggregate file work ${Math.round(Object.values(durations).reduce((a, b) => a + b, 0))} ms (not shard elapsed). Setup ${Math.round(totals.setup)} ms; imports/collection ${Math.round(totals.imports)} ms; bodies/hooks ${Math.round(totals.body)} ms.\n`;
    const stepSummary = readEnv("GITHUB_STEP_SUMMARY");
    if (stepSummary) appendFileSync(stepSummary, summary);
    console.log(durationsLogLine(durations));
  }
}
