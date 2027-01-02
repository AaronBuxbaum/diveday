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

  it("gives the deploying role to that one job, for the commit CI proved", () => {
    expect(workflow.match(/role-to-assume:/g)).toHaveLength(1);
    expect(job("infrastructure")).toContain("role-to-assume: ${{ vars.AWS_MAIN_DEPLOY_ROLE_ARN }}");
    expect(job("infrastructure")).toContain("ref: ${{ needs.choose.outputs.sha }}");
  });

  it("asks whether the commit is on the branch main, never on a tag of that name", () => {
    expect(job("choose")).toContain("...refs/heads/main");
  });

  it("reports a failed run as an issue", () => {
    expect(job("report")).toContain("--workflow aws-deploy");
    expect(ALERTS["aws-deploy"].touches).toContain(".github/workflows/aws-deploy.yml");
  });
});
