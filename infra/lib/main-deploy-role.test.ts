import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { mustExist } from "../../src/lib/platform/must-exist";
import { InfraStack } from "./infra-stack";
import { admits, trustConditionsOf } from "./oidc-trust.test-support";
import { resourcesOf } from "./template.test-support";

const app = new cdk.App();
const template = Template.fromStack(
  new InfraStack(app, "DiveDay", { env: { account: "123456789012", region: "us-east-1" } }),
);
const [roleId, role] = mustExist(
  Object.entries(
    resourcesOf(
      template,
      "AWS::IAM::Role",
      z.looseObject({ AssumeRolePolicyDocument: z.unknown() }),
      { Properties: { RoleName: "diveday-github-actions-main-deploy" } },
    ),
  )[0],
  "the role",
);
const statements = Object.values(
  resourcesOf(
    template,
    "AWS::IAM::Policy",
    z.looseObject({
      Roles: z.array(z.unknown()).default([]),
      PolicyDocument: z.object({ Statement: z.array(z.record(z.string(), z.unknown())) }),
    }),
  ),
)
  .filter(({ Properties }) => JSON.stringify(Properties.Roles).includes(roleId))
  .flatMap(({ Properties }) => Properties.PolicyDocument.Statement);

const MAIN = "repo:AaronBuxbaum@5578581/diveday@1302222351:ref:refs/heads/main";
const WORKFLOW = "AaronBuxbaum/diveday/.github/workflows/aws-deploy.yml";
const conditions = trustConditionsOf(role.Properties.AssumeRolePolicyDocument);
const claims = (job_workflow_ref: string, sub = MAIN) => ({
  aud: "sts.amazonaws.com",
  sub,
  job_workflow_ref,
});

describe("the role that deploys a green main with nobody watching", () => {
  it("admits main's deploy workflow", () => {
    expect(admits(conditions, claims(`${WORKFLOW}@refs/heads/main`))).toBe(true);
  });

  it.each([
    ["a pull request's copy of the workflow", claims(`${WORKFLOW}@refs/pull/7/merge`)],
    ["a branch's copy, dispatched", claims(`${WORKFLOW}@refs/heads/attacker`)],
    ["a tag named main", claims(`${WORKFLOW}@refs/tags/main`)],
    [
      "another workflow on main",
      claims("AaronBuxbaum/diveday/.github/workflows/ci.yml@refs/heads/main"),
    ],
    [
      "main's workflow from another branch's run",
      claims(`${WORKFLOW}@refs/heads/main`, MAIN.replace("heads/main", "heads/feature")),
    ],
    ["a job that names no workflow", { aud: "sts.amazonaws.com", sub: MAIN }],
  ])("refuses %s", (_label, token) => {
    expect(admits(conditions, token)).toBe(false);
  });

  it("matches every claim exactly, never by pattern", () => {
    expect(Object.keys(conditions)).toEqual(["StringEquals"]);
  });

  it("reads the app's own settings, and no other secret", () => {
    const settings = { Ref: expect.stringMatching(/^AppSettings/) };
    expect(
      statements.filter(({ Action }) => JSON.stringify(Action).includes("secretsmanager:")),
    ).toEqual([
      expect.objectContaining({ Effect: "Allow", Resource: settings }),
      expect.objectContaining({ Effect: "Deny", NotResource: settings }),
    ]);
  });
});
