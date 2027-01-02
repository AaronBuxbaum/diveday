import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../.github/workflows/agent-evals.yml", import.meta.url),
  "utf8",
);
const steps = workflow
  .slice(workflow.indexOf("\n  measured:"))
  .split(/\n {6}- /)
  .slice(1);

describe("the measured agent-eval job", () => {
  it("keeps the pull-request token out of the step that runs claude", () => {
    const arms = steps.filter((step) => step.includes("claude-code"));
    expect(arms).toHaveLength(1);
    expect(arms[0]).not.toMatch(/GH_TOKEN|github\.token|gh api/);
    const posting = steps.filter((step) => step.includes("GH_TOKEN"));
    expect(posting).toHaveLength(1);
    expect(posting[0]).toMatch(/gh api/);
    expect(posting[0]).not.toMatch(/claude|ANTHROPIC_API_KEY/);
  });
});

describe("a run with no API key", () => {
  const key = workflow.slice(workflow.indexOf("\n  key:"), workflow.indexOf("\n  measured:"));
  const measured = workflow.slice(workflow.indexOf("\n  measured:"));

  it("cancels itself and can never end green", () => {
    expect(key).toMatch(/actions\/runs\/\$GITHUB_RUN_ID\/cancel/);
    expect(key).toMatch(/exit 1/);
    expect(key).not.toMatch(/exit 0|continue-on-error/);
  });

  it("measures only when the key is there", () => {
    expect(measured).toMatch(/needs: key\n {4}if: needs\.key\.outputs\.present == 'true'/);
  });
});
