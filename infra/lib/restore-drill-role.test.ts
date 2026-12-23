import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { mustExist } from "../../src/lib/platform/must-exist";
import { InfraStack } from "./infra-stack";

/**
 * The restore drill's OIDC role (issue #2986). `.github/workflows/restore-drill.yml` assumes it
 * to read the newest database dump, which holds every password hash and medical answer in the
 * platform, so what it may do and who may assume it is the whole security argument: read-only,
 * one prefix of one bucket, and only from the `restore-drill` environment.
 */
const renderedStack = z.looseObject({
  Resources: z.record(
    z.string(),
    z.looseObject({
      Type: z.string(),
      Properties: z.record(z.string(), z.unknown()).default({}),
    }),
  ),
  Outputs: z.record(z.string(), z.unknown()),
});
const policyDocument = z.object({ Statement: z.array(z.record(z.string(), z.unknown())) });

function synthesize() {
  const app = new cdk.App();
  const stack = new InfraStack(app, "DiveDay", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  return renderedStack.parse(Template.fromStack(stack).toJSON());
}

function drillRole(template: ReturnType<typeof synthesize>) {
  const entry = Object.entries(template.Resources).find(
    ([, resource]) =>
      resource.Type === "AWS::IAM::Role" &&
      resource.Properties.RoleName === "diveday-github-actions-restore-drill",
  );
  expect(entry, "GitHubActionsRestoreDrillRole must exist").toBeDefined();
  return mustExist(entry, "the role");
}

function attachedStatements(template: ReturnType<typeof synthesize>, roleLogicalId: string) {
  return Object.values(template.Resources)
    .filter((resource) => resource.Type === "AWS::IAM::Policy")
    .filter((resource) => (JSON.stringify(resource.Properties.Roles) ?? "").includes(roleLogicalId))
    .flatMap((resource) => policyDocument.parse(resource.Properties.PolicyDocument).Statement);
}

describe("GitHubActionsRestoreDrillRole", () => {
  it("is trusted from the restore-drill environment alone", () => {
    const [, role] = drillRole(synthesize());
    const trust = JSON.stringify(role.Properties.AssumeRolePolicyDocument);
    expect(trust).toContain(
      '"token.actions.githubusercontent.com:sub":"repo:AaronBuxbaum@5578581/diveday@1302222351:environment:restore-drill"',
    );
    // Not a wildcard subject, not a branch, not the deploy environment.
    expect(trust).not.toContain(":*");
    expect(trust).not.toContain("pull_request");
    expect(trust).not.toContain("infra-deploy");
    expect(trust).toContain("sts.amazonaws.com");
  });

  it("can only list and read objects under dumps/ in the dump bucket, and never write", () => {
    const template = synthesize();
    const [logicalId] = drillRole(template);
    const statements = attachedStatements(template, logicalId);
    const allows = statements.filter((statement) => statement.Effect === "Allow");
    const actions = allows.flatMap((statement) => [statement.Action].flat());
    expect([...actions].sort()).toEqual([
      "ecr-public:GetAuthorizationToken",
      "s3:GetObject",
      "s3:ListBucket",
      "sts:GetServiceBearerToken",
    ]);
    const s3Allows = allows.filter((statement) => String(statement.Action).startsWith("s3:"));
    const serialized = JSON.stringify(s3Allows);
    for (const write of ["Put", "Delete", "Acl", "Abort", "Replicate", "RestoreObject"]) {
      expect(JSON.stringify(actions)).not.toContain(write);
    }
    for (const statement of s3Allows) {
      const resources = [statement.Resource].flat();
      expect(resources.length).toBeGreaterThan(0);
      expect(resources).not.toContain("*");
    }
    // Reads are the dump prefix only, and listing is narrowed to it by a condition.
    const getObject = allows.find((statement) => statement.Action === "s3:GetObject");
    expect(JSON.stringify(getObject?.Resource)).toContain("DatabaseDumpBucket");
    expect(JSON.stringify(getObject?.Resource)).toContain("/dumps/*");
    const list = allows.find((statement) => statement.Action === "s3:ListBucket");
    expect(JSON.stringify(list?.Resource)).toContain("DatabaseDumpBucket");
    expect(JSON.stringify(list?.Condition)).toContain("dumps/*");
    expect(serialized).not.toContain("BundleBucket");
    expect(serialized).not.toContain("Backup");
  });

  it("may sign in to ECR Public and mint the bearer token it needs", () => {
    const template = synthesize();
    const [logicalId] = drillRole(template);
    const allows = attachedStatements(template, logicalId).filter(
      (statement) => statement.Effect === "Allow",
    );
    const bearer = allows.find((statement) => statement.Action === "sts:GetServiceBearerToken");
    // A condition on sts:AWSServiceName does not match the real request (AccessDenied in
    // production, 2026-10-29), so the statement must stay unconditioned.
    expect(bearer?.Condition).toBeUndefined();
    expect(bearer?.Resource).toBe("*");
    const signIn = allows.find(
      (statement) => statement.Action === "ecr-public:GetAuthorizationToken",
    );
    expect(signIn?.Resource).toBe("*");
    expect(signIn?.Condition).toBeUndefined();
  });

  it("can never read a secret, and publishes its ARN as an output", () => {
    const template = synthesize();
    const [logicalId] = drillRole(template);
    const denies = attachedStatements(template, logicalId).filter(
      (statement) => statement.Effect === "Deny",
    );
    expect(JSON.stringify(denies)).toContain("secretsmanager:GetSecretValue");
    expect(template.Outputs.GitHubActionsRestoreDrillRoleArn).toBeDefined();
  });
});
