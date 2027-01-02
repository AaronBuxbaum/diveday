import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { goesTo } from "../../config/env-registry.mjs";
import { envExampleKeys, fillEnvExample, readEnvExample } from "./credentials-document";
import { InfraStack } from "./infra-stack";
import { MANUAL_ACTION_CATEGORIES, renderManualActionsDoc } from "./manual-actions";
import { resourcesOf } from "./template.test-support";

const named = z.looseObject({
  Properties: z.looseObject({ Name: z.string().optional() }).optional(),
});
const secretDocument = z.looseObject({
  Properties: z.looseObject({ SecretString: z.unknown().optional() }),
});

/**
 * The only automated coverage `infra/` has. `pnpm check` never deploys, so these
 * assertions are about the shape of the synthesized template: what leaks, what
 * is missing, and what has silently drifted from the documents around it.
 *
 * Everything here is a property that has already gone wrong once, or that
 * nothing else in the repo would notice.
 */

function synthesize() {
  const app = new cdk.App();
  const stack = new InfraStack(app, "DiveDay", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  return { stack, template: Template.fromStack(stack) };
}

/**
 * Every resource type that can grant `secretsmanager:GetSecretValue`, not just
 * `AWS::IAM::Policy`.
 *
 * Scanning only inline user/role policies was the original gap: a later
 * `credentialsSecret.addToResourcePolicy(...)` -- the natural construct for
 * cross-account access, and therefore the most likely future edit -- synthesizes
 * an `AWS::SecretsManager::ResourcePolicy` that nothing here would have looked
 * at, leaving the ADR's central claim asserted by a test that could not see the
 * thing contradicting it.
 */
function policyStatements(template: Template): string[] {
  return [
    "AWS::IAM::Policy",
    "AWS::IAM::ManagedPolicy",
    "AWS::IAM::Role",
    "AWS::SecretsManager::ResourcePolicy",
  ]
    .flatMap((type) => Object.values(template.findResources(type)))
    .flatMap((resource) => {
      const properties =
        z.looseObject({ Properties: z.record(z.string(), z.unknown()).optional() }).parse(resource)
          .Properties ?? {};
      const documents = [
        properties.PolicyDocument,
        properties.AssumeRolePolicyDocument,
        ...(
          z
            .array(z.looseObject({ PolicyDocument: z.unknown().optional() }))
            .optional()
            .parse(properties.Policies) ?? []
        ).map((policy) => policy.PolicyDocument),
      ].filter(Boolean);
      return documents.flatMap((document) =>
        z
          .array(z.unknown())
          .parse(
            z.looseObject({ Statement: z.array(z.unknown()).optional() }).parse(document)
              .Statement ?? [],
          ),
      );
    })
    .map((statement) => JSON.stringify(statement));
}

describe("the synthesized stack", () => {
  it("puts no credential material in any output", () => {
    const { template } = synthesize();
    const outputs = template.toJSON().Outputs ?? {};

    // A `CfnOutput` is the one stack surface that resolves to plaintext for
    // anyone holding `cloudformation:DescribeStacks` -- which the deployer and
    // both read-only MCP users do. `IAMUserSecretKey` published the reg-suit
    // secret this way for months.
    for (const [name, output] of Object.entries<{ Value: unknown }>(outputs)) {
      const rendered = JSON.stringify(output.Value);
      expect(rendered, `output ${name} resolves an access key secret`).not.toMatch(
        /"SecretAccessKey"/,
      );
    }
  });

  it("routes every minted access key into the credentials secret and nowhere else", () => {
    const { template } = synthesize();
    const keys = template.findResources("AWS::IAM::AccessKey");
    const secrets = template.findResources("AWS::SecretsManager::Secret");

    // Five: the credentials document, the app-secret seed, the cron bearer
    // token (S19b, read only by the dispatcher Lambda), the direct connection
    // string the weekly pg_dump reads (S20), and the app's settings on AWS.
    // A person supplies the value of the last two, which deploy holding "unset"
    // and "{}", so neither is part of the hand-off document below.
    expect(Object.keys(secrets)).toHaveLength(5);
    const secret = Object.values(secrets).find(
      (resource) => named.parse(resource).Properties?.Name === "diveday/env",
    );
    expect(secret, "the credentials document is missing").toBeDefined();
    const body = JSON.stringify(secretDocument.parse(secret).Properties.SecretString);

    // Every key's secret half has to appear in the document; a key minted and
    // then not delivered is a credential nobody can ever use.
    for (const logicalId of Object.keys(keys)) {
      expect(body, `${logicalId} is minted but missing from the credentials secret`).toContain(
        `"${logicalId}"`,
      );
    }
    expect(Object.keys(keys).length).toBeGreaterThanOrEqual(8);
  });

  it("generates one stable app-secret root without exposing it as an output", () => {
    const { template } = synthesize();
    const secrets = template.findResources("AWS::SecretsManager::Secret");
    const seed = z
      .looseObject({
        Properties: z.looseObject({ GenerateSecretString: z.unknown().optional() }).optional(),
      })
      .optional()
      .parse(
        Object.values(secrets).find(
          (resource) =>
            z
              .looseObject({
                Properties: z.looseObject({ Name: z.string().optional() }).optional(),
              })
              .parse(resource).Properties?.Name === "diveday/app-secret-seed",
        ),
      );
    expect(seed?.Properties?.GenerateSecretString).toBeDefined();

    const outputs = JSON.stringify(template.toJSON().Outputs ?? {});
    expect(outputs).not.toContain("diveday/app-secret-seed");
    expect(outputs).not.toContain("resolve:secretsmanager");
  });

  it("drives every access key's rotation from the one stack parameter", () => {
    const { template } = synthesize();
    const accessKeys = resourcesOf(
      template,
      "AWS::IAM::AccessKey",
      z.looseObject({ Serial: z.unknown().optional() }),
    );
    for (const [logicalId, key] of Object.entries(accessKeys)) {
      // A `Ref` to the parameter, never a synth-time literal. A literal would
      // mean the value came from context, and context is not remembered between
      // deploys -- the next flag-less deploy would rotate every key back to 1 and
      // delete the ones in use.
      expect(key.Properties.Serial, `${logicalId} cannot be rotated by deploying`).toEqual({
        Ref: "CredentialSerial",
      });
    }
  });

  it("remembers the rotation serial across deploys", () => {
    const { template } = synthesize();
    const parameter = template.toJSON().Parameters?.CredentialSerial;
    expect(parameter, "rotation must be a stack parameter, not a context value").toBeDefined();
    expect(parameter.Type).toBe("Number");
    expect(parameter.Default).toBe(1);
    expect(parameter.MinValue).toBe(1);
  });

  it("denies the GitHub Actions CI roles every secret but the one the deploy role needs", () => {
    const { template } = synthesize();
    const denials = policyStatements(template).filter(
      (statement) =>
        statement.includes('"Deny"') && statement.includes("secretsmanager:GetSecretValue"),
    );
    // One for GitHubActionsCdkDiffRole (unscoped -- it can never read any
    // secret), and one for GitHubActionsCdkDeployRole -- scoped by NotResource
    // to every secret except the credentials document, rather than
    // Resource "*", since that one role is deliberately allowed to read exactly
    // that one secret (ADR 20260811-ci-deploy-full-wizard). The deploy role's
    // actual resource writes run under the bootstrap deploy-role's own
    // permissions, not this one's, so these Denies are what bound the CI caller
    // directly.
    //
    // Was four until 2026-09-02 (issue #1243): the two read-only MCP users
    // carried one each, and both users are gone -- no consumer was ever wired
    // up, so they were two live access keys and two rotation-list entries for
    // nothing.
    //
    // Three since #2543: GitHubActionsRegSuitRole carries the same unscoped deny
    // as the diff role, so the bucket-scoped CI role can never read a secret.
    //
    // Four since #2986: GitHubActionsRestoreDrillRole, which can read every database dump,
    // carries it too.
    //
    // Five with GitHubActionsMainDeployRole, which deploys with nobody watching.
    expect(denials).toHaveLength(5);
    const deployRoleDeny = denials.find((statement) => statement.includes("NotResource"));
    expect(deployRoleDeny, "the deploy role's deny must be scoped via NotResource").toBeDefined();
    expect(deployRoleDeny).toContain("CredentialsEnvDocument");
  });

  // `cdk deploy` skips uploading a file whose name is already in the bucket, so whoever can write the
  // names it reads chooses what it applies (ADR 20270102-deploy-to-aws-on-merge).
  it("lets a branch's diff write templates to its own folder and assume no bootstrap role", () => {
    const { template } = synthesize();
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
      .filter(({ Properties }) =>
        JSON.stringify(Properties.Roles).includes("GitHubActionsCdkDiffRole"),
      )
      .flatMap(({ Properties }) => Properties.PolicyDocument.Statement)
      .filter(({ Effect }) => Effect === "Allow");
    expect(statements.length).toBeGreaterThan(0);
    expect(JSON.stringify(statements)).not.toContain("sts:AssumeRole");
    const writes = statements.filter(({ Action }) => JSON.stringify(Action).includes("s3:Put"));
    expect(writes).toHaveLength(1);
    expect(JSON.stringify(writes[0]?.Resource)).toMatch(/-assets-[^"]*\/diff\/\*"/);
  });

  it("lets the comparing roles read published templates so CreateChangeSet can fetch them, read-only", () => {
    const { template } = synthesize();
    const statements = policyStatements(template).filter((statement) =>
      statement.includes('"Sid":"ReadPublishedTemplates"'),
    );
    expect(statements).toHaveLength(2);
    const [statement] = statements;
    expect(statement).toContain("s3:GetObject");
    expect(statement).toContain("-assets-");
    expect(statement).not.toMatch(/s3:(Put|Delete|List)/);
  });

  it("lets the diff role pass only bootstrap execution roles to CloudFormation", () => {
    const { template } = synthesize();
    const arn = (suffix: string) => ({
      "Fn::Join": ["", ["arn:", { Ref: "AWS::Partition" }, suffix]],
    });
    const statements = policyStatements(template).map((statement) => JSON.parse(statement));
    const pass = statements.filter((statement) => statement.Sid === "PassExecutionRoleForDiff");
    expect(pass).toHaveLength(2);
    expect(pass[0]).toEqual({
      Sid: "PassExecutionRoleForDiff",
      Effect: "Allow",
      Action: "iam:PassRole",
      Resource: arn(":iam::123456789012:role/cdk-hnb659fds-cfn-exec-role-123456789012-us-east-1"),
      Condition: { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" } },
    });
    const diff = statements.find((statement) => statement.Sid === "DiffAgainstDeployedStack");
    expect(diff.Action).toEqual([
      "cloudformation:DescribeStacks",
      "cloudformation:GetTemplate",
      "cloudformation:CreateChangeSet",
      "cloudformation:DescribeChangeSet",
      "cloudformation:DeleteChangeSet",
    ]);
    const bootstrap = statements.filter(
      (statement) => statement.Sid === "ReadBootstrapStackForDiff",
    );
    expect(bootstrap).toEqual([
      {
        Sid: "ReadBootstrapStackForDiff",
        Effect: "Allow",
        Action: "cloudformation:DescribeStacks",
        Resource: arn(":cloudformation:us-east-1:123456789012:stack/CDKToolkit/*"),
      },
    ]);
    const [roleId] = Object.keys(
      template.findResources("AWS::IAM::Role", {
        Properties: { RoleName: "diveday-github-actions-cdk-diff" },
      }),
    );
    expect(roleId).toBeDefined();
    const policies = template.findResources("AWS::IAM::Policy", {
      Properties: { Roles: [{ Ref: roleId }] },
    });
    const allowedActions = Object.values(policies).flatMap((policy) =>
      policy.Properties.PolicyDocument.Statement.filter(
        (statement: { Effect: string }) => statement.Effect === "Allow",
      ).flatMap((statement: { Action: string | string[] }) => statement.Action),
    );
    expect(allowedActions.filter((action: string) => action.startsWith("cloudformation:"))).toEqual(
      [
        "cloudformation:DescribeStacks",
        "cloudformation:GetTemplate",
        "cloudformation:CreateChangeSet",
        "cloudformation:DescribeChangeSet",
        "cloudformation:DeleteChangeSet",
        "cloudformation:DescribeStacks",
      ],
    );
    expect(allowedActions).not.toContain("*");
  });

  it("scopes the deploy role's SES read to the one identity, and keeps it read-only", () => {
    const { template } = synthesize();
    const statements = policyStatements(template).filter((statement) =>
      statement.includes('"Sid":"ReadSesIdentityDkimTokens"'),
    );
    expect(statements).toHaveLength(1);
    const [statement] = statements;
    // The wizard only ever reads DKIM tokens. Anything that could *change* an
    // identity, or reach every identity in the account, is out of scope for a
    // role a CI job assumes.
    expect(statement).toContain("ses:GetEmailIdentity");
    expect(statement).toContain("identity/");
    expect(statement).not.toContain('"Resource":"*"');
    expect(statement).not.toContain("ses:Send");
    expect(statement).not.toContain("ses:Delete");
    expect(statement).not.toContain("ses:Put");
  });

  it("grants read access to the credentials secret to exactly one identity, scoped to that one secret", () => {
    const { template } = synthesize();
    const allows = policyStatements(template).filter(
      (statement) =>
        statement.includes("secretsmanager:GetSecretValue") && !statement.includes('"Deny"'),
    );
    // Exactly five reads exist in the whole stack, each scoped to one secret:
    // GitHubActionsCdkDeployRole reads the credentials document and the dump
    // connection for provisioning; the database-dump job reads only that dump
    // connection (S20); the cron dispatcher reads only the app secret seed (S19b);
    // the main deploy role reads only the app's settings. Nothing may read on "*".
    expect(
      allows,
      "a new secretsmanager:GetSecretValue Allow appeared -- every read must be scoped to one named secret",
    ).toHaveLength(5);
    for (const statement of allows) {
      expect(statement).not.toContain('"Resource":"*"');
    }
    // Resource-scoped to the credentials document's own ARN, never "*" -- an
    // unscoped Allow here would read every credential in the account, not just
    // the one document the wizard needs (ADR 20260811-ci-deploy-full-wizard).
    const documentReads = allows.filter((statement) =>
      statement.includes("CredentialsEnvDocument"),
    );
    expect(
      documentReads,
      "only GitHubActionsCdkDeployRole's post-deploy-wizard read may reach the credentials document",
    ).toHaveLength(1);
    // Only the deploy role and dump job read the connection string. Neither may
    // also reach the credentials document the wizard needs.
    const dumpReads = allows.filter((statement) => statement.includes("DatabaseDumpConnection"));
    expect(dumpReads).toHaveLength(2);
    expect(allows.filter((statement) => statement.includes("AppSettings"))).toHaveLength(1);
    for (const statement of dumpReads) {
      expect(statement).not.toContain("CredentialsEnvDocument");
    }
  });

  it("scopes the deploy role's Vercel-sync checkpoint access to its own parameter path", () => {
    const { template } = synthesize();
    const ssmGrants = policyStatements(template).filter(
      (statement) => statement.includes("ssm:PutParameter") && statement.includes("GetParameter"),
    );
    expect(ssmGrants).toHaveLength(1);
    expect(ssmGrants[0]).toContain("/diveday/env-sync/vercel/*");
    expect(ssmGrants[0]).not.toContain('"Resource":"*"');
  });

  it("scopes the access-key pruner to the identities this stack owns", () => {
    const { template } = synthesize();
    const pruning = policyStatements(template).filter((statement) =>
      statement.includes("iam:DeleteAccessKey"),
    );
    expect(pruning).toHaveLength(1);
    // A function that deletes IAM access keys must never be able to reach one it
    // does not own -- a human's, or another service's.
    expect(pruning[0]).not.toContain('"Resource":"*"');
    expect(pruning[0]).toContain("RegSuitUser");
  });

  it("runs the pruner only after every key exists, and not on rotation", () => {
    const { template } = synthesize();
    const pruner = Object.values(
      resourcesOf(
        template,
        "AWS::CloudFormation::CustomResource",
        z.record(z.string(), z.unknown()),
      ),
    ).find((resource) => "UserNames" in resource.Properties);
    if (!pruner) throw new Error("the access key pruner custom resource is gone");
    const accessKeys = Object.keys(template.findResources("AWS::IAM::AccessKey"));

    // "Keep the newest key" is only correct once CloudFormation's own key is the
    // newest. Run it a moment early and it keeps a hand-minted key and deletes
    // the managed one.
    for (const logicalId of accessKeys) {
      expect(pruner.DependsOn, `pruner may run before ${logicalId} exists`).toContain(logicalId);
    }

    // The serial must stay out of its properties. With it in, a rotation
    // re-invokes the pruner to delete the outgoing key during the same update in
    // which CloudFormation is already deleting it -- racing the stack's cleanup
    // for no gain, since after one run every user holds exactly one key.
    expect(JSON.stringify(pruner.Properties)).not.toContain("CredentialSerial");
  });

  it("keeps the long manual-action checklist out of CloudFormation outputs", () => {
    const { template } = synthesize();
    const outputNames = Object.keys(template.toJSON().Outputs ?? {});
    expect(outputNames.some((name) => name.startsWith("ManualActions"))).toBe(false);
    expect(template.toJSON().Outputs?.PostDeployWizard).toBeDefined();
  });
});

describe("the manual-action registry", () => {
  it("states a destination or an outcome for every action", () => {
    const { stack } = synthesize();
    expect(stack.manualActions.length).toBeGreaterThan(0);
    for (const action of stack.manualActions) {
      // The whole point of the record type: a step with nothing to run and
      // nowhere to put the result is a note, not an action.
      expect(action.why, `${action.id} does not say why it is manual`).not.toBe("");
      expect(
        action.store ?? action.produces ?? action.verify,
        `${action.id} says neither where its result goes nor how to tell it worked`,
      ).toBeDefined();
      expect(MANUAL_ACTION_CATEGORIES).toContain(action.category);
      // A check with no stated outcome is not a check.
      if (action.category === "Verification") {
        expect(action.verify, `${action.id} verifies nothing`).toBeDefined();
      }
      // `onFailure` answers a question `verify` has to have asked.
      if (action.onFailure !== undefined) {
        expect(action.verify, `${action.id} has a recovery but no check`).toBeDefined();
      }
    }
  });

  it("uses unique, stable ids", () => {
    const { stack } = synthesize();
    const ids = stack.manualActions.map((action) => action.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("numbers the checklist in the order it is read", () => {
    const { stack } = synthesize();
    const numbers = [...renderManualActionsDoc(stack.manualActions).matchAll(/^\[(\d+)\] /gm)].map(
      (match) => Number(match[1]),
    );
    // Numbering used to come off the registry array, so moving one record
    // between categories put [9] under Verification while Credentials ran to
    // [10]. A reader following the list top to bottom must see 1..n.
    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
    expect(numbers).toHaveLength(stack.manualActions.length);
  });

  it("leaves no unresolved CDK token in the rendered text", () => {
    const { stack } = synthesize();
    const rendered = renderManualActionsDoc(stack.manualActions);
    // A token here would print as `${Token[TOKEN.42]}` in the generated doc,
    // which is read outside a deploy. Actions name the output carrying a
    // deploy-time value instead of embedding it.
    expect(rendered).not.toMatch(/\$\{Token\[/);
    expect(rendered).not.toContain("${AWS::");
  });

  it("matches the committed checklist", async () => {
    const { stack } = synthesize();
    // Regenerate with `pnpm test infra -u` after changing the registry.
    await expect(renderManualActionsDoc(stack.manualActions)).toMatchFileSnapshot(
      "../../docs/engineering/manual-actions.md",
    );
  });
});

describe("the credentials document", () => {
  it("keeps static reg-suit AWS credentials local while sending only the bucket to GitHub", () => {
    expect(goesTo("REG_SUIT_AWS_REGION", "local")).toBe(true);
    expect(goesTo("REG_SUIT_AWS_ACCESS_KEY_ID", "local")).toBe(true);
    expect(goesTo("REG_SUIT_AWS_SECRET_ACCESS_KEY", "local")).toBe(true);
    expect(goesTo("REG_SUIT_S3_BUCKET_NAME", "local")).toBe(true);
    expect(goesTo("REG_SUIT_S3_BUCKET_NAME", "github")).toBe(true);
    for (const key of [
      "REG_SUIT_AWS_REGION",
      "REG_SUIT_AWS_ACCESS_KEY_ID",
      "REG_SUIT_AWS_SECRET_ACCESS_KEY",
    ]) {
      expect(goesTo(key, "github"), `${key} must not be sent to GitHub`).toBe(false);
    }
  });

  it("fills only keys .env.example actually declares", () => {
    expect(() => fillEnvExample("FOO=\n", { BAR: "x" })).toThrow(/declares no BAR/);
  });

  it("leaves comments, blanks, and unfilled keys byte-for-byte alone", () => {
    const template = "# a comment\n\nFOO=\nBAR=already\n";
    expect(fillEnvExample(template, { FOO: "filled" })).toBe(
      "# a comment\n\nFOO=filled\nBAR=already\n",
    );
  });

  it("supplies a value for every AWS credential .env.example declares", () => {
    const { template } = synthesize();
    const secret = Object.values(template.findResources("AWS::SecretsManager::Secret")).find(
      (resource) => named.parse(resource).Properties?.Name === "diveday/env",
    );
    expect(secret, "the credentials document is missing").toBeDefined();
    const body = JSON.stringify(secretDocument.parse(secret).Properties.SecretString);

    // The drift guard in the other direction: `fillEnvExample` throws when the
    // stack names a key `.env.example` dropped, and this catches a *new* AWS
    // credential added to `.env.example` that the stack never fills -- which
    // would otherwise ship an empty line under a comment promising a value.
    const unfilled = envExampleKeys(readEnvExample())
      .filter((key) => /_AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|REGION)$/.test(key))
      .filter((key) => !body.includes(`${key}=`) || body.includes(`${key}=\\n`));
    expect(unfilled, "declared in .env.example but left blank in the secret").toEqual([]);
  });

  it("keeps generic deployment credentials out of .env.example and in a profile block", () => {
    const { template } = synthesize();
    const keys = envExampleKeys(readEnvExample());
    expect(keys).not.toContain("AWS_ACCOUNT_ID");
    expect(keys).not.toContain("AWS_ACCESS_KEY_ID");
    expect(keys).not.toContain("AWS_SECRET_ACCESS_KEY");
    expect(keys).not.toContain("AWS_DEFAULT_REGION");

    const secret = Object.values(template.findResources("AWS::SecretsManager::Secret")).find(
      (resource) => named.parse(resource).Properties?.Name === "diveday/env",
    );
    expect(JSON.stringify(secret)).toContain("[diveday-deployer]");
  });
});
