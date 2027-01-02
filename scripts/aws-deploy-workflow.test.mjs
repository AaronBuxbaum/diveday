import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALERTS } from "./workflow-alert.mjs";

const workflow = readFileSync(
  path.join(import.meta.dirname, "..", ".github/workflows/aws-deploy.yml"),
  "utf8",
);
const job = (name) =>
  workflow.split(/^ {2}(?=[a-z]+:$)/m).find((part) => part.startsWith(`${name}:`));

describe("the workflow that deploys a green main to AWS", () => {
  it("does nothing until its role exists, and never from another ref than main", () => {
    expect(job("choose")).toContain("vars.AWS_MAIN_DEPLOY_ROLE_ARN != ''");
    expect(job("choose")).toContain("github.ref == 'refs/heads/main'");
  });

  it("deploys only the templates it compared, and only when nothing in them is held", () => {
    const steps = [
      "infra-changes.mjs",
      "infra-held.mjs changes.json held.txt --unattended",
      "cdk deploy --app cdk.out",
    ];
    const at = steps.map((step) => job("infrastructure").indexOf(step));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(-1);
    expect(job("infrastructure")).toMatch(
      /if: steps\.held\.outputs\.found == 'false'\n\s+run: \|\n\s+pnpm exec cdk deploy/,
    );
  });

  it("deploys the commit CI proved, infrastructure and app", () => {
    for (const name of ["infrastructure", "app"])
      expect(job(name)).toContain("ref: ${{ needs.choose.outputs.sha }}");
  });

  it("deploys the app only when its own switch is on", () => {
    expect(job("app")).toMatch(/if: vars\.AWS_APP_DEPLOY == 'true' && /);
  });

  it("migrates and builds without the AWS role, then tries the release before visitors get it", () => {
    const steps = [
      "aws-app.mjs settings",
      'AWS_ACCESS_KEY_ID: ""',
      "prepare-production.mjs",
      "open-next build",
      'rm "$SETTINGS"',
      "cdk deploy DiveDayWeb",
      "aws-app.mjs check",
      "aws-app.mjs promote",
    ];
    const at = steps.map((step) => job("app").indexOf(step));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("gives the deploying role to the three jobs that deploy, and no other", () => {
    const withRole = workflow
      .split(/^ {2}(?=[\w-]+:$)/m)
      .filter((part) => /id-token|MAIN_DEPLOY_ROLE_ARN \}\}/.test(part))
      .map((part) => part.slice(0, part.indexOf(":")));
    expect(withRole).toEqual(["infrastructure", "app", "undo"]);
  });

  it("never lets a newer deploy take the place of a waiting undo", () => {
    expect(workflow).toContain("group: ${{ inputs.undo && 'aws-undo' || 'aws-deploy' }}");
    for (const name of ["app", "undo"]) expect(job(name)).toContain("group: aws-app\n");
  });

  it("undoes only from main, and deploys nothing in that run", () => {
    expect(job("undo")).toContain("github.ref == 'refs/heads/main'");
    expect(job("choose")).toContain("!inputs.undo");
  });

  it("asks whether the commit is on the branch main, never on a tag of that name", () => {
    expect(job("choose")).toContain("...refs/heads/main");
  });

  it("reports a failed run as an issue", () => {
    expect(job("report")).toContain("--workflow aws-deploy");
    expect(ALERTS["aws-deploy"].touches).toContain(".github/workflows/aws-deploy.yml");
  });
});
