import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { InfraStack } from "./infra-stack";

/**
 * Visual regression bucket pruner tests (ADR 20260826-prune-visual-bucket).
 */
function template() {
  const app = new cdk.App();
  const stack = new InfraStack(app, "DiveDayVisualPrunerTest", {
    env: { account: "123456789012", region: "us-east-1" },
  });
  return Template.fromStack(stack);
}

describe("visual regression bucket pruner", () => {
  // Six-hourly since 2026-09-10 (issue #1651), nightly before that. The cadence
  // changes nothing about what is kept -- ten main baselines by count and a
  // 24-hour floor under everything else -- only how long an already-collectable
  // branch snapshot waits, which falls from up to ~48h to ~30h.
  it("runs on EventBridge Scheduler every six hours", () => {
    expect(() => {
      template().hasResourceProperties("AWS::Scheduler::Schedule", {
        Name: "diveday-visual-bucket-pruner",
        ScheduleExpression: "cron(0 */6 * * ? *)",
        ScheduleExpressionTimezone: "Etc/UTC",
        FlexibleTimeWindow: { Mode: "OFF" },
      });
    }).not.toThrow();
  });

  it("is a Lambda with the bucket and repo environment variables", () => {
    expect(() => {
      template().hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: "diveday-visual-bucket-pruner",
        Runtime: "nodejs26.x",
        Timeout: 900,
        Environment: {
          Variables: Match.objectLike({
            GITHUB_REPO: "AaronBuxbaum/diveday",
            DEFAULT_BRANCH: "main",
          }),
        },
      });
    }).not.toThrow();
  });

  it("holds scoped IAM permissions on the visual regression bucket only", () => {
    const rendered = template();
    expect(() => {
      rendered.hasResourceProperties("AWS::IAM::Policy", {
        PolicyDocument: Match.objectLike({
          Statement: Match.arrayWith([
            Match.objectLike({ Sid: "ListVisualBucketOnly", Action: "s3:ListBucket" }),
            Match.objectLike({
              Sid: "ManageVisualBucketObjects",
              Action: ["s3:GetObject", "s3:DeleteObject"],
            }),
          ]),
        }),
      });
    }).not.toThrow();
  });

  it("keeps its own log group bounded to 1 month retention", () => {
    expect(() => {
      template().hasResourceProperties("AWS::Logs::LogGroup", {
        LogGroupName: "/aws/lambda/diveday-visual-bucket-pruner",
        RetentionInDays: 30,
      });
    }).not.toThrow();
  });

  // The pruner keeps ten main baselines by COUNT plus a 24-hour floor; the
  // lifecycle rule counts only days. At 30 the rule deleted the very snapshots
  // the pruner preserved, and a run with no baseline reports `Changed: 0`,
  // which reads exactly like nothing broke. The rule may only ever be a floor
  // beneath the pruner, so this pins it well past anything the pruner keeps.
  // 60 since 2026-09-10, down from 180 (issue #1651): still sixty chances for
  // the pruner to act first, and it bounds the pruner-stopped failure rather
  // than steady state. This case is the guard that stops a future tightening
  // dropping the floor inside the pruner's own horizon.
  it("expires objects far beyond the pruner's own retention, never inside it", () => {
    expect(() => {
      template().hasResourceProperties("AWS::S3::Bucket", {
        LifecycleConfiguration: {
          Rules: Match.arrayWith([
            Match.objectLike({
              Id: "expire-old-visual-snapshots",
              Status: "Enabled",
              ExpirationInDays: 60,
            }),
          ]),
        },
      });
    }).not.toThrow();
  });
});
