import * as cdk from "aws-cdk-lib";
import * as codebuild from "aws-cdk-lib/aws-codebuild";
import * as iam from "aws-cdk-lib/aws-iam";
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
import { DUMP_CONNECTION_SECRET_NAME, DUMP_POSTGRES_IMAGE, DUMP_PREFIX } from "./shared";
import type { addSms } from "./sms";

export function addClusterDump(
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
  const { cdkDeployRole, databaseDumpBucket, dumpConnectionSecret } = ctx;
  // 20. The full-cluster dump -- the layer that can restore a login. See ADR
  // 20260812-platform-database-dump, and S11 for DatabaseDumpBucket: its own
  // bucket since 2026-08-15, unversioned, everything in it gone at 35 days.
  //
  // The per-shop bundles in S2 of the runbook are built from the *export* seam,
  // which exists so a shop can leave. Its NOT_INCLUDED list deliberately
  // withholds `user_accounts`, `account_tokens` and `calendar_feeds` -- correct
  // for portability (a departing shop must not receive password hashes), and it
  // means a restore from bundles alone reconstitutes every shop, every booking
  // and every waiver, and nobody who can sign in. Until now the only thing
  // covering that gap was Neon PITR, for however long its window is.
  //
  // Why CodeBuild and not a Lambda: `pg_dump` is a binary this account does not
  // otherwise have, and a full dump is not a memory-bounded 300-second job.
  // CodeBuild runs an arbitrary public image on a schedule with no VPC, no NAT
  // and no cluster to keep warm, which makes it the cheapest host in AWS for
  // "run one Postgres client tool once a week". The image is pinned to the
  // Postgres major version (17) so the client is never older
  // than the server -- the one direction `pg_dump` refuses.
  //
  // Cost: build.general1.small is billed by the minute; a dump of this database
  // is a couple of minutes, so this is cents a month, plus the S3 storage the
  // 35-day expiry bounds.
  const dumpLogs = new logs.LogGroup(this, "DatabaseDumpLogs", {
    logGroupName: "/aws/codebuild/diveday-database-dump",
    retention: logs.RetentionDays.THREE_MONTHS,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });

  // Write-only into one prefix of one bucket, and read of one secret. The same
  // posture as the uploader user in S11 and for the same reason: the principal
  // that runs unattended every week must not be able to read a dump back out,
  // because a dump is the most sensitive object in this account. Restoring one
  // is a human act with the admin profile.
  //
  // Still prefix-scoped after the 2026-08-15 split, when the prefix stopped
  // being the boundary. It costs nothing, it keeps this grant honest about
  // what the job writes, and the alternative -- widening it to the bucket
  // because the bucket is now dedicated -- is how a dedicated bucket stops
  // being dedicated.
  const dumpRole = new iam.Role(this, "DatabaseDumpRole", {
    assumedBy: new iam.ServicePrincipal("codebuild.amazonaws.com"),
    description:
      "Runs the weekly full-cluster pg_dump (S20). Write-only into the dump bucket's dumps/ prefix.",
  });
  dumpRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "WriteDatabaseDumpsOnly",
      actions: ["s3:PutObject", "s3:AbortMultipartUpload"],
      resources: [databaseDumpBucket.arnForObjects(`${DUMP_PREFIX}*`)],
    }),
  );
  dumpRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "ConfirmDatabaseDumpLanded",
      // The size read-back at the end of the buildspec. `s3:GetObject` is
      // needed for HeadObject, so it is scoped to the prefix this job wrote in
      // the bucket it wrote it to -- it has no grant of any kind on the bundle
      // bucket, so a shop's exported waivers under `exports/` are not merely
      // out of scope, they are out of reach.
      actions: ["s3:GetObject"],
      resources: [databaseDumpBucket.arnForObjects(`${DUMP_PREFIX}*`)],
    }),
  );
  dumpConnectionSecret.grantRead(dumpRole);
  dumpLogs.grantWrite(dumpRole);

  // Written as a CfnProject rather than through the codebuild construct
  // library: the L2 pulls in a source/artifact model this has no use for (there
  // is no repository to clone and no artifact to publish -- the job's output is
  // an S3 PUT it makes itself), and NO_SOURCE with an inline buildspec is the
  // whole configuration.
  const dumpProject = new codebuild.CfnProject(this, "DatabaseDumpProject", {
    name: "diveday-database-dump",
    description:
      "Weekly full-cluster pg_dump to the dump bucket's dumps/ prefix. See docs/engineering/backup-and-restore-runbook.md section 2c.",
    serviceRole: dumpRole.roleArn,
    artifacts: { type: "NO_ARTIFACTS" },
    // 30 minutes is far more than a dump of this database needs and costs
    // nothing unless it is used; what it buys is that a slow night finishes
    // rather than leaving a truncated object behind.
    timeoutInMinutes: 30,
    environment: {
      type: "LINUX_CONTAINER",
      computeType: "BUILD_GENERAL1_SMALL",
      // The official Postgres image via AWS's own ECR Public mirror, so the
      // pull needs no Docker Hub credential and is not rate-limited.
      image: DUMP_POSTGRES_IMAGE,
      imagePullCredentialsType: "CODEBUILD",
      environmentVariables: [
        { name: "BUCKET", value: databaseDumpBucket.bucketName },
        { name: "PREFIX", value: DUMP_PREFIX },
        { name: "CONNECTION_SECRET", value: dumpConnectionSecret.secretName },
      ],
    },
    logsConfig: {
      cloudWatchLogs: { status: "ENABLED", groupName: dumpLogs.logGroupName },
    },
    source: {
      type: "NO_SOURCE",
      // `sh`, not bash: the alpine image has no bash, and CodeBuild runs each
      // command through the image's own /bin/sh.
      //
      // The dump is *streamed*: pg_dump writes its custom-format output to
      // stdout, gzip compresses it, and `aws s3 cp -` multipart-uploads it. No
      // temporary file, so the job needs no disk headroom and a failure part-way
      // leaves an aborted multipart upload (expired after a day by the dump
      // bucket's lifecycle rule, S11) rather than a half-written object that
      // looks complete.
      //
      // `set -o pipefail` is what makes that safe. Without it the exit status is
      // the *last* command's -- the upload -- so a pg_dump that died mid-stream
      // would upload a truncated dump and report success, which is the single
      // worst outcome available here.
      buildSpec: JSON.stringify(
        {
          version: "0.2",
          phases: {
            install: {
              commands: [
                // The image has psql tooling and no AWS CLI; alpine's own
                // package is enough to read a secret and PUT an object.
                "apk add --no-cache aws-cli",
              ],
            },
            build: {
              commands: [
                "set -eu",
                "set -o pipefail",
                'CONNECTION="$(aws secretsmanager get-secret-value --secret-id "$CONNECTION_SECRET" --query SecretString --output text)"',
                // The named refusal. If the infra-deploy workflow has not
                // provisioned the URI, fail loudly rather than emit a zero-byte object.
                `if [ -z "$CONNECTION" ] || [ "$CONNECTION" = "unset" ]; then echo "The ${DUMP_CONNECTION_SECRET_NAME} secret has not been provisioned -- configure NEON_API_KEY and NEON_PROJECT_ID on the infra-deploy environment and run an infra deploy."; exit 1; fi`,
                // `$PREFIX` unbraced: the next character is a `$`, so the
                // variable name cannot run on, and it keeps this out of the
                // `${...}`-in-a-string shape that reads as a botched template
                // literal to every linter and every reviewer.
                'KEY="$PREFIX$(date -u +%Y-%m-%d)/diveday.dump.gz"',
                'echo "Dumping to s3://$BUCKET/$KEY"',
                // --no-owner/--no-privileges: the restore target is a fresh
                // Neon branch whose roles are not this cluster's, and a dump
                // that insists on them fails on every GRANT.
                // --format=custom so pg_restore can reorder, parallelise, and
                // restore a single table without replaying the whole file.
                'pg_dump --dbname="$CONNECTION" --format=custom --no-owner --no-privileges --compress=0 | gzip -6 | aws s3 cp - "s3://$BUCKET/$KEY" --expected-size 1073741824',
                // Read the object's own size back rather than trusting the
                // upload's exit code alone -- the one check that distinguishes
                // "PUT accepted" from "a dump is there".
                'aws s3api head-object --bucket "$BUCKET" --key "$KEY" --query ContentLength --output text',
              ],
            },
          },
        },
        null,
        2,
      ),
    },
  });

  // Initialize one recovery point only when the deploy workflow has just
  // replaced the placeholder secret. A normal infra deployment does not
  // create an extra full-cluster copy.
  cdkDeployRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "StartFirstDatabaseDump",
      actions: ["codebuild:StartBuild"],
      resources: [dumpProject.attrArn],
    }),
  );

  // Weekly, Monday 05:30 UTC: after the export pass (05:07, config/crons.json) and
  // well before the Tuesday 06:00 watchdog that now checks this prefix too, so
  // one week's dump and one week's bundles are always the same run date.
  const dumpSchedulerRole = new iam.Role(this, "DatabaseDumpSchedulerRole", {
    assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
    description: "Lets EventBridge Scheduler start the weekly database dump build.",
  });
  dumpSchedulerRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "StartDatabaseDumpBuild",
      actions: ["codebuild:StartBuild"],
      resources: [dumpProject.attrArn],
    }),
  );

  new scheduler.CfnSchedule(this, "DatabaseDumpSchedule", {
    name: "diveday-database-dump",
    description:
      "Weekly full-cluster pg_dump into the dump bucket's dumps/ prefix (S20). The layer that can restore a login.",
    flexibleTimeWindow: { mode: "OFF" },
    scheduleExpression: "cron(30 5 ? * MON *)",
    scheduleExpressionTimezone: "Etc/UTC",
    target: {
      // A universal target: Scheduler calls the CodeBuild API directly, so
      // there is no Lambda in the middle whose only job is one SDK call.
      arn: "arn:aws:scheduler:::aws-sdk:codebuild:startBuild",
      roleArn: dumpSchedulerRole.roleArn,
      input: JSON.stringify({ ProjectName: dumpProject.name }),
      retryPolicy: {
        maximumRetryAttempts: 3,
        maximumEventAgeInSeconds: 3600,
      },
    },
  });

  new cdk.CfnOutput(this, "DatabaseDumpSetup", {
    value: dumpConnectionSecret.secretName,
    description:
      "Name of the secret the weekly full-cluster pg_dump reads. The infra-deploy workflow provisions its direct Neon URI after deployment; configure NEON_API_KEY and NEON_PROJECT_ID on that GitHub environment. See docs/engineering/backup-and-restore-runbook.md section 2c.",
  });
}
