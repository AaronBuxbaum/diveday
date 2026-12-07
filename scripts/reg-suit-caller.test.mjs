import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CI = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
const VISUAL = readFileSync(path.join(ROOT, ".github/workflows/visual.yml"), "utf8");
const REGCONFIG = JSON.parse(readFileSync(path.join(ROOT, "regconfig.json"), "utf8"));

/** A top-level job of ci.yml, or of visual.yml, the visual pipeline ci.yml calls. */
function job(id) {
  const header = `\n  ${id}:\n`;
  const text = [CI, VISUAL].find((workflow) => workflow.includes(header));
  if (!text) throw new Error(`missing CI job ${id}`);
  return text.slice(text.indexOf(header) + header.length).split(/\n {2}[a-z0-9-]+:\n/u)[0];
}

describe("reg-suit consumer workflow", () => {
  it("preserves selective capture planning for the trusted publisher", () => {
    const planner = job("visual-plan");
    expect(planner).toContain(
      "scripts/visual-affected.mjs --list visual-list.full.json --out visual-list.json --all --github-output",
    );
    expect(planner).toContain("--light-only");
    expect(planner).toContain("--base");
    expect(planner).toContain("--all --github-output");
    expect(planner).toContain("node scripts/reg-suit-keys.mjs --github-env");
    expect(planner).toContain("node scripts/wait-for-baseline.mjs");
    expect(planner).toContain("FRESH_START: ${{ steps.baseline.outputs.fresh_start }}");
    expect(planner).toContain('[ "${FRESH_START}" = "true" ]');
    const pipeline = job("visual-pipeline");
    expect(pipeline).toContain("uses: ./.github/workflows/visual.yml");
    expect(pipeline).toContain("capture-mode: ${{ needs.visual-plan.outputs.mode }}");
    expect(pipeline).toContain("capture-shards: ${{ needs.visual-plan.outputs.shards }}");
    expect(pipeline).toContain("capture-count: ${{ needs.visual-plan.outputs.count }}");
    expect(VISUAL).toContain("shard: ${{ fromJSON(inputs.capture-shards || '[1]') }}");
  });

  it("uploads screenshots and capture intents to the trusted publisher", () => {
    const visual = job("visual");
    expect(visual).toMatch(
      /^[ \t]+path: \|\n[ \t]+e2e\/screenshots\/\*\.png\n[ \t]+e2e\/capture-manifest\/\*\.json\n[ \t]+if-no-files-found: error$/mu,
    );
    expect(visual).not.toMatch(/^\s+path: e2e\/screenshots\/$/mu);
  });

  it("calls main's publisher, the one identity its OIDC role trusts (#3274)", () => {
    const publisher = job("visual-publish");
    expect(publisher).toContain("      id-token: write");
    expect(publisher).not.toContain("pull-requests: write");
    // GitHub mints `@main` as job_workflow_ref `...reg-suit-publish.yml@refs/heads/main`,
    // the value GitHubActionsRegSuitRole's trust names (infra/lib/stack/github-ci.ts S18).
    // A SHA, another branch or `./.github/workflows/...` would be refused by AWS.
    expect(publisher).toMatch(
      /^ {4}uses: AaronBuxbaum\/diveday\/\.github\/workflows\/reg-suit-publish\.yml@main(?: #.*)?$/mu,
    );
    expect(`${CI}${VISUAL}`.match(/uses: \S*reg-suit-publish\.yml/gu)).toHaveLength(1);
    expect(`${CI}${VISUAL}`).not.toContain("./.github/workflows/reg-suit-publish.yml");
    expect(readFileSync(path.join(ROOT, "infra/lib/stack/shared.ts"), "utf8")).toContain(
      '".github/workflows/reg-suit-publish.yml@refs/heads/main"',
    );
    expect(publisher).not.toContain("steps:");
    expect(publisher).toContain("capture-mode: ${{ inputs.capture-mode }}");
    expect(publisher).toContain("capture-shards: ${{ inputs.capture-shards }}");
    expect(publisher).toContain(
      "github.event.pull_request.head.repo.full_name == github.repository",
    );
  });

  it("keeps comment permission in a separate job without an ID token", () => {
    const report = job("visual-report");
    expect(report).toContain("      pull-requests: write");
    expect(report).not.toContain("id-token: write");
    expect(report).toContain("needs: [visual-publish, visual]");
    expect(report).toContain(
      "ref: ${{ github.event_name == 'pull_request' && 'refs/heads/main' || github.sha }}",
    );
    // The baseline is main's own manifest and blobs in the bucket; nothing is cached for it.
    expect(report).not.toContain("actions/cache");
    expect(report).not.toContain("visual-screenshots-");
    expect(report).not.toContain("id-token: write");
  });

  it("passes only the bucket secret to the reusable publisher", () => {
    const publisher = job("visual-publish");
    expect(publisher).toContain("REG_SUIT_S3_BUCKET_NAME: ${{ secrets.REG_SUIT_S3_BUCKET_NAME }}");
    expect(publisher).not.toContain("REG_SUIT_AWS_REGION");
    expect(publisher).not.toContain("REG_SUIT_AWS_ACCESS_KEY_ID");
    expect(publisher).not.toContain("REG_SUIT_AWS_SECRET_ACCESS_KEY");
  });

  it("passes fork context to the required-job verdict", () => {
    expect(job("ci-result")).toContain(
      "PR_IS_FORK: ${{ github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository }}",
    );
  });

  it("removes credentials and the notifier from the default reg-suit config", () => {
    expect(JSON.stringify(REGCONFIG)).not.toMatch(
      /credentials|accessKeyId|secretAccessKey|reg-notify-github-plugin|clientId/iu,
    );
  });
});
