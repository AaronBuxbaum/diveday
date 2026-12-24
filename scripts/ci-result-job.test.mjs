import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CI_JOBS, VISUAL_PIPELINE_JOBS } from "./ci-merge-verdict.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CI = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const VISUAL = readFileSync(path.join(ROOT, ".github/workflows/visual.yml"), "utf8");

/** Top-level job ids: two-space keys after `jobs:`. */
function jobIds(text) {
  const body = text.slice(text.indexOf("\njobs:\n"));
  return [...body.matchAll(/^ {2}([a-z0-9-]+):$/gmu)].map((match) => match[1]);
}

/** The block list under `ci-result`'s `needs:`. */
function resultNeeds(text) {
  const job = text.slice(text.indexOf("\n  ci-result:\n"));
  const lines = job.slice(job.indexOf("\n    needs:\n") + "\n    needs:\n".length).split("\n");
  const end = lines.findIndex((line) => !line.startsWith("      - "));
  return lines.slice(0, end).map((line) => line.slice("      - ".length));
}

/**
 * Jobs that wait for `ci-result` (`needs: [..., ci-result]`). They report after the verdict and
 * never gate it, like the risk card, so the verdict cannot list them in its own `needs`.
 */
function afterVerdict(text) {
  const body = text.slice(text.indexOf("\njobs:\n"));
  return [
    ...body.matchAll(
      /^ {2}([a-z0-9-]+):\n(?:(?! {2}[a-z0-9-]+:\n)[\s\S])*?^ {4}needs: \[[^\]]*\bci-result\b/gmu,
    ),
  ].map((match) => match[1]);
}

/**
 * `CI result` is the stable check to require in main's ruleset. The current
 * visible ruleset does not require it yet. A job left out of its `needs:` could
 * fail while the aggregate went green, so every other job must be listed.
 */
describe("the CI result job", () => {
  it("needs every other job in ci.yml", () => {
    const reportsAfter = afterVerdict(CI);
    expect(reportsAfter).toEqual(["risk-card"]);
    const others = jobIds(CI).filter((id) => id !== "ci-result" && !reportsAfter.includes(id));
    expect(others.length).toBeGreaterThan(5);
    expect(resultNeeds(CI).sort()).toEqual(others.sort());
    // `stack-gate` decides whether the run happens at all and skips every lower layer, so the
    // merge verdict does not read it as a lane of its own. `visual-pipeline` is read as the jobs
    // of visual.yml, each by its own id.
    expect([...CI_JOBS].sort()).toEqual(
      [
        ...others.filter((id) => id !== "stack-gate" && id !== "visual-pipeline"),
        ...VISUAL_PIPELINE_JOBS,
      ].sort(),
    );
  });

  it("hands every job of the visual pipeline back to the verdict", () => {
    const ids = jobIds(VISUAL);
    expect(ids.filter((id) => id !== "outcome").sort()).toEqual([...VISUAL_PIPELINE_JOBS].sort());
    const outcome = VISUAL.slice(VISUAL.indexOf("\n  outcome:\n"));
    expect(outcome).toContain(`needs: [${VISUAL_PIPELINE_JOBS.join(", ")}]`);
    expect(outcome).toMatch(/^ {4}if: \$\{\{ !cancelled\(\) \}\}$/mu);
    expect(VISUAL).toContain("value: ${{ jobs.outcome.outputs.needs }}");
    expect(CI).toContain("uses: ./.github/workflows/visual.yml");
  });

  it("runs even when a job it needs failed, not on a cancelled run, and keeps a stable aggregate name", () => {
    const job = CI.slice(CI.indexOf("\n  ci-result:\n"));
    expect(job).toMatch(/^ {4}name: CI result$/mu);
    expect(job).toMatch(
      /^ {4}if: \$\{\{ !cancelled\(\) && github\.event_name != 'schedule' \}\}$/mu,
    );
  });

  it("passes a lower stack layer as covered by the top and runs the verdict only where CI ran", () => {
    // main requires `CI result`; a skipped check can read as missing, so a lower layer answers.
    const job = CI.slice(CI.indexOf("\n  ci-result:\n"));
    const gate = CI.slice(CI.indexOf("\n  stack-gate:\n")).split(/\n {2}[a-z0-9-]+:\n/u)[1];
    expect(gate).toContain("covered_by: ${{ steps.gate.outputs.covered_by }}");
    expect(job).toContain("name: Lower layer of a stack");
    expect(job).toContain("      checks: write");
    expect(job).toMatch(
      /run: node scripts\/ci-stack-gate\.mjs --cover\n {8}env:\n(?: {10}[A-Z_]+: [^\n]+\n)*? {10}CHECK_RUN_ID: \$\{\{ job\.check_run_id \}\}/u,
    );
    expect(job).toContain("COVERED_BY: ${{ needs.stack-gate.outputs.covered_by }}");
    expect(job).toMatch(
      /name: Every required job passed\n {8}if: \$\{\{ needs\.stack-gate\.outputs\.run != 'false' \}\}/u,
    );
  });

  it("checks current PR candidate identity with read-only pull request access", () => {
    const job = CI.slice(CI.indexOf("\n  ci-result:\n"));
    expect(job).toContain("      pull-requests: read");
    expect(job).toContain("          GITHUB_SHA: ${{ github.sha }}");
    expect(job).toContain("          PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}");
    expect(job).toContain("          PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}");
    expect(job).toContain("          GH_TOKEN: ${{ github.token }}");
  });

  it("keeps the complete unit and Playwright shard fleets", () => {
    const job = (id) => {
      const header = `\n  ${id}:\n`;
      const text = CI.includes(header) ? CI : VISUAL;
      return text.slice(text.indexOf(header) + header.length).split(/\n {2}[a-z0-9-]+:\n/u)[0];
    };
    expect(job("unit-tests")).toMatch(/^ {8}shard: \[1, 2, 3, 4, 5, 6\]$/mu);
    expect(job("unit-tests")).toContain("timeout-minutes: 15");
    expect(job("unit-tests")).toContain("--shard=${{ matrix.shard }}/6");
    expect(job("unit-tests")).toContain("--coverage.enabled");
    expect(job("coverage-floors")).toContain(
      "pnpm exec vitest run --merge-reports --reporter=dot --coverage.enabled",
    );
    expect(job("coverage-floors")).toContain(
      'node scripts/coverage-floors.mjs --base "${STACK_BASE_SHA:-origin/$BASE_REF}" --was coverage-main/coverage-final.json',
    );
    expect(job("playwright")).toMatch(/^ {8}shard: \[1, 2, 3, 4, 5, 6\]$/mu);
    expect(job("playwright")).toMatch(
      /- name: Run non-visual Playwright tests\n {8}env:\n {10}SKIP: [^\n]+\n {10}E2E_WORKERS: "2"/u,
    );
    expect(job("changes")).toContain("grep -E '^scripts/persona-bots/'");
    expect(job("visual")).toContain("shard: ${{ fromJSON(inputs.capture-shards || '[1]') }}");
    expect(job("visual")).toMatch(/^\s+E2E_WORKERS: "2"$/mu);
    for (const id of ["unit-tests", "playwright", "visual"]) {
      expect(job(id)).not.toMatch(/^\s+exclude:/mu);
    }
  });
});

it("refreshes complete historical unit fleets rather than assuming today's shard count", () => {
  const refresh = readFileSync(path.join(ROOT, ".github/workflows/durations-refresh.yml"), "utf8");
  expect(refresh).toContain("want_unit=$(grep -c");
  expect(refresh).toContain('"$want_unit" -gt 0');
  expect(refresh).toContain('-eq "$want_unit"');
  expect(refresh).not.toContain("-eq 4");
});
