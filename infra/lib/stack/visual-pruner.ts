import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import type { InfraStack } from "../infra-stack";
import type { addBackups } from "./backups";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { addCredentialsSecret } from "./credentials-secret";
import type { addGithubCi } from "./github-ci";
import type { addManualActions } from "./manual-actions";
import type { addObservability } from "./observability";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import { NODEJS_RUNTIME } from "./shared";
import type { addSms } from "./sms";

export function addVisualPruner(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails> &
    ReturnType<typeof addSesCredential> &
    ReturnType<typeof addSms> &
    ReturnType<typeof addBackups> &
    ReturnType<typeof addObservability> &
    ReturnType<typeof addCredentialsSecret> &
    ReturnType<typeof addManualActions> &
    ReturnType<typeof addGithubCi>,
) {
  const { bucket, bundleLambdaHandler } = ctx;
  // 21. Visual Regression Bucket Pruner -- cleans up stale visual snapshot prefixes
  // from S3 while preserving the active main baseline (ADR 20260826-prune-visual-bucket).
  //
  // Replaces the unconditional 7-day S3 lifecycle rule which deleted all snapshots
  // after 7 days (including the active main baseline during quiet periods).
  //
  // The pruner queries the GitHub REST API for recent commits on main, identifies
  // the newest commit that has a published snapshot (out.json) in S3, lists all
  // snapshot prefixes, and removes all non-baseline prefixes in 1000-object batches.
  const visualBucketPrunerLogs = new logs.LogGroup(this, "VisualBucketPrunerLogs", {
    logGroupName: "/aws/lambda/diveday-visual-bucket-pruner",
    retention: logs.RetentionDays.ONE_MONTH,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });

  const visualBucketPruner = new lambda.Function(this, "VisualBucketPruner", {
    functionName: "diveday-visual-bucket-pruner",
    runtime: NODEJS_RUNTIME,
    handler: "index.handler",
    timeout: cdk.Duration.minutes(15),
    memorySize: 512,
    logGroup: visualBucketPrunerLogs,
    environment: {
      BUCKET: bucket.bucketName,
      GITHUB_REPO: "AaronBuxbaum/diveday",
      DEFAULT_BRANCH: "main",
    },
    code: lambda.Code.fromInline(
      bundleLambdaHandler(path.join(__dirname, "..", "visual-bucket-pruner-handler.ts")),
    ),
  });

  visualBucketPruner.addToRolePolicy(
    new iam.PolicyStatement({
      sid: "ListVisualBucketOnly",
      actions: ["s3:ListBucket"],
      resources: [bucket.bucketArn],
    }),
  );
  visualBucketPruner.addToRolePolicy(
    new iam.PolicyStatement({
      sid: "ManageVisualBucketObjects",
      actions: ["s3:GetObject", "s3:DeleteObject"],
      resources: [bucket.arnForObjects("*")],
    }),
  );

  const visualBucketPrunerSchedulerRole = new iam.Role(this, "VisualBucketPrunerSchedulerRole", {
    assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
    description: "Lets EventBridge Scheduler invoke the visual bucket pruner.",
  });
  visualBucketPruner.grantInvoke(visualBucketPrunerSchedulerRole);

  // Every six hours, on the hour. Prunes stale snapshots from PRs and old
  // commits, preserving the active main baseline.
  //
  // It was nightly at 04:00 UTC until 2026-09-10 (issue #1651). Nothing about
  // what the pruner keeps changed -- ten main baselines by count, and a
  // 24-hour floor under everything else. What changed is how long a snapshot
  // that is already past that floor waits to be collected: with one run a day
  // a branch snapshot lived up to ~48 hours (24h floor plus up to 24h until
  // the next run), and at four runs a day it lives ~30. Branch snapshots are
  // the dominant term in this bucket's size (ADR 20260826-prune-visual-bucket),
  // so this is the one lever here that touches steady-state storage without
  // touching a single retention guarantee. It does not touch the request bill,
  // which is where the money actually is -- see the cost-guardrails runbook.
  new scheduler.CfnSchedule(this, "VisualBucketPrunerSchedule", {
    name: "diveday-visual-bucket-pruner",
    description:
      "Six-hourly cleanup of stale visual regression testing snapshots in S3, preserving the active main baseline.",
    flexibleTimeWindow: { mode: "OFF" },
    scheduleExpression: "cron(0 */6 * * ? *)",
    scheduleExpressionTimezone: "Etc/UTC",
    target: {
      arn: visualBucketPruner.functionArn,
      roleArn: visualBucketPrunerSchedulerRole.roleArn,
      retryPolicy: {
        maximumRetryAttempts: 2,
        maximumEventAgeInSeconds: 3600,
      },
    },
  });

  new cdk.CfnOutput(this, "VisualBucketPrunerName", {
    value: visualBucketPruner.functionName,
    description:
      "Six-hourly cleaner for stale visual regression snapshots. Preserves the active main baseline. Invoke by hand to test: aws lambda invoke --function-name diveday-visual-bucket-pruner /dev/stdout",
  });

  // 22 was the external uptime monitor. It is now a stack of its own,
  // infra/lib/global-stack.ts, pinned to us-east-1 -- Route 53 publishes
  // HealthCheckStatus there and nowhere else, and this stack's region is a
  // constant that is meant to be able to move (config/aws-regions.mjs,
  // docs/engineering/region-migration.md).
}
