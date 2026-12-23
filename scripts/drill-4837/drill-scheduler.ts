#!/usr/bin/env node
/**
 * The isolated EventBridge -> Lambda -> app path for the restore-cutover drill, as its own CDK app.
 * `InfraStack` owns fixed-name production resources and defaults to the live origin, so a drill
 * never deploys it. Context: drillAccount and drillOrigin are required; drillState and
 * drillStopLambda are optional. Run order: README.md.
 */
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as esbuild from "esbuild";
import { drillOrigin } from "./drill-origin";

const CRON_PATH = "/api/cron/waiver-seals";

function required(app: cdk.App, key: string): string {
  const value: unknown = app.node.tryGetContext(key);
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`drill: pass -c ${key}=...; there is no default.`);
  }
  return value.trim();
}

const app = new cdk.App();
const account = required(app, "drillAccount");
if (!/^\d{12}$/.test(account)) throw new Error("drill: drillAccount must be 12 digits.");
const origin = drillOrigin(required(app, "drillOrigin"));
const state: unknown = app.node.tryGetContext("drillState") ?? "DISABLED";
if (state !== "ENABLED" && state !== "DISABLED") {
  throw new Error("drill: drillState must be ENABLED or DISABLED.");
}
const stop: unknown = app.node.tryGetContext("drillStopLambda") ?? "false";
if (stop !== "true" && stop !== "false") {
  throw new Error("drill: drillStopLambda must be true or false.");
}

const stack = new cdk.Stack(app, "DiveDayDrill4837", {
  stackName: "diveday-drill-4837",
  env: { account, region: "us-east-1" },
  // No assets, so no CDKToolkit bootstrap stack is needed in the drill account.
  synthesizer: new cdk.BootstraplessSynthesizer(),
  tags: { Project: "diveday-drill-4837" },
});

const cronSecret = new secretsmanager.Secret(stack, "CronSecret", {
  description: "Drill-only bearer token. Also set as CRON_SECRET on the isolated Vercel project.",
  generateSecretString: { passwordLength: 64, excludePunctuation: true },
  removalPolicy: cdk.RemovalPolicy.DESTROY,
});

const bundle = esbuild.buildSync({
  entryPoints: [path.join(__dirname, "drill-cron-entry.ts")],
  write: false,
  bundle: true,
  minify: true,
  target: "node26",
  format: "cjs",
  platform: "node",
  external: ["@aws-sdk/*"],
}).outputFiles[0].text;

const dispatcher = new lambda.Function(stack, "Dispatcher", {
  // Same runtime, timeout and no-retry settings as infra/lib/stack/backup-watch.ts.
  runtime: new lambda.Runtime("nodejs26.x", lambda.RuntimeFamily.NODEJS, {
    supportsInlineCode: true,
  }),
  handler: "index.handler",
  timeout: cdk.Duration.seconds(345),
  retryAttempts: 0,
  maxEventAge: cdk.Duration.minutes(2),
  ...(stop === "true" ? { reservedConcurrentExecutions: 0 } : {}),
  logGroup: new logs.LogGroup(stack, "DispatcherLogs", {
    retention: logs.RetentionDays.ONE_MONTH,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  }),
  environment: { APP_ORIGIN: origin, CRON_SECRET_ID: cronSecret.secretArn },
  code: lambda.Code.fromInline(bundle),
});
cronSecret.grantRead(dispatcher);

const role = new iam.Role(stack, "SchedulerRole", {
  assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com").withConditions({
    StringEquals: { "aws:SourceAccount": account },
  }),
});
dispatcher.grantInvoke(role);

const schedule = new scheduler.CfnSchedule(stack, "WaiverSeals", {
  name: "diveday-drill-4837-waiver-seals",
  description: `Drill only. Calls ${CRON_PATH} on ${origin}.`,
  state,
  flexibleTimeWindow: { mode: "OFF" },
  scheduleExpression: "rate(5 minutes)",
  target: {
    arn: dispatcher.functionArn,
    roleArn: role.roleArn,
    retryPolicy: { maximumRetryAttempts: 0 },
    input: JSON.stringify({
      path: CRON_PATH,
      executionId: "<aws.scheduler.execution-id>",
      scheduledTime: "<aws.scheduler.scheduled-time>",
      scheduleArn: "<aws.scheduler.schedule-arn>",
    }),
  },
});
// The role's invoke policy must exist before the first firing.
schedule.node.addDependency(role);

// Names only. The secret's value is never an output.
new cdk.CfnOutput(stack, "FunctionName", { value: dispatcher.functionName });
new cdk.CfnOutput(stack, "ScheduleName", { value: "diveday-drill-4837-waiver-seals" });
new cdk.CfnOutput(stack, "CronSecretArn", { value: cronSecret.secretArn });
