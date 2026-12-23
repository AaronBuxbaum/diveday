import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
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
import { DUMP_PREFIX, eventBridgeCron, NODEJS_RUNTIME } from "./shared";
import type { addSms } from "./sms";

export function addBackupWatch(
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
  const {
    alarmAction,
    backupBucket,
    bundleLambdaHandler,
    cronSecret,
    databaseDumpBucket,
    observabilityAlarms,
    webhookHost,
  } = ctx;
  // 19. Did the weekly platform backup actually land? See ADR
  // 20260812-platform-backup-runner, and S11 for the bucket it reads.
  //
  // This is the half of the backup that cannot live on Vercel, for two
  // independent reasons:
  //
  //  1. **Nothing on the application side can see the bucket.** The uploader
  //     credential is PutObject-only by design (S11), so the cron route knows
  //     only that each PUT was accepted -- never that the object is there, or
  //     that the pass ran at all. Reading the bucket back needs a different
  //     principal, and giving the app that reach would undo the write-only
  //     property that makes the credential safe to keep in Vercel.
  //  2. **A backup whose only alarm shares fate with the thing being backed
  //     up is not much of an alarm.** If the Vercel project is suspended,
  //     deleted, or its crons silently stop, the pass stops and every signal
  //     that would have told us -- the cron's own log line, its Sentry
  //     check-in -- stops with it. Absence of evidence looks identical to a
  //     healthy quiet week. This check runs in the account that holds the
  //     bucket, on AWS's schedule, and fires precisely *because* nothing
  //     arrived.
  //
  // Cost: nothing. EventBridge Scheduler's first 14 million invocations and
  // Lambda's first million requests are both always-free allowances, and this
  // is 52 invocations a year.
  const backupFreshnessLogs = new logs.LogGroup(this, "BackupFreshnessCheckLogs", {
    // Named for the function so Lambda writes here instead of creating its
    // own group, which would have no retention and keep every line forever.
    logGroupName: "/aws/lambda/diveday-backup-freshness-check",
    retention: logs.RetentionDays.ONE_MONTH,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });

  // Eight days, not seven: the pass is weekly, so a threshold of exactly one
  // week would alarm on an ordinary run that drifted by an hour. Eight leaves
  // a day of slack and still catches a single missed week.
  const backupMaxAgeDays = 8;

  // The floor under "that object is a database dump". Deliberately far below
  // any real one -- DiveDay's schema alone is over a hundred tables, so even
  // a dump of an empty cluster gzips to tens of kilobytes -- because this
  // exists to catch a zero-byte, truncated or overwritten object, not to
  // judge whether a dump is healthy. A floor that can never fire on a genuine
  // dump is worth more than a tighter one somebody learns to ignore.
  //
  // Not a substitute for the S11 grant that stops the uploader reaching this
  // prefix at all: anyone who can still write here can write plausible bytes.
  // It is the half that also catches an *accidental* truncation, which no
  // amount of IAM narrowing would.
  const minDumpBytes = 4096;

  const backupFreshnessCheck = new lambda.Function(this, "BackupFreshnessCheck", {
    functionName: "diveday-backup-freshness-check",
    runtime: NODEJS_RUNTIME,
    handler: "index.handler",
    timeout: cdk.Duration.seconds(60),
    logGroup: backupFreshnessLogs,
    environment: {
      BUCKET: backupBucket.bucketName,
      // A second bucket to read, still one function to run. The dump left the
      // bundles' bucket on 2026-08-15 (S11) and this is the whole cost of
      // that on this side: one more environment value and one more
      // ListBucket. Splitting the watchdog too would have been the expensive
      // way to pay for it -- see the note above checkDump.
      DUMP_BUCKET: databaseDumpBucket.bucketName,
      TOPIC_ARN: observabilityAlarms.topicArn,
      MAX_AGE_DAYS: String(backupMaxAgeDays),
      DUMP_PREFIX,
      MIN_DUMP_BYTES: String(minDumpBytes),
    },
    // Inline for the same reason as the SMS forwarder in S10: a couple of
    // dozen lines against SDK clients the runtime already ships, where a
    // bundling step would be more moving parts than the function.
    //
    // One ListObjectsV2 answers the whole question. Delimiter "/" over the
    // "exports/" prefix returns each run's date folder as a common prefix
    // rather than listing every object, and "YYYY-MM-DD" sorts
    // lexicographically into chronological order -- so the newest run is the
    // last element, in one call, with no pagination until the year 2045.
    code: lambda.Code.fromInline(`
const { S3Client, ListObjectsV2Command } = require("@aws-sdk/client-s3");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const s3 = new S3Client({});
const sns = new SNSClient({});

const DAY_MS = 86400000;

async function alarm(subject, message) {
  console.log(JSON.stringify({ event: "backup_freshness.alarm", subject }));
  await sns.send(new PublishCommand({
    TopicArn: process.env.TOPIC_ARN,
    Subject: subject,
    Message: message,
  }));
}

// The dump (S20) is the layer that can restore a *login*, and it has exactly the
// same blind spot as the bundles: its writer is write-only, so nothing on the
// writing side can tell that the object arrived. Checked here rather than in a
// second watchdog -- it is one more ListObjectsV2, now against one more BUCKET,
// and two alarms with the same trigger and the same reader is one too many.
//
// That the dump moved to its own bucket on 2026-08-15 changed the argument by
// exactly one word: "one more prefix" became "one more bucket", which is one
// more ListBucket grant on the role below and nothing else. A second function
// would have been a second schedule, a second log group, a second retry policy
// and a second thing to remember exists -- for one ListObjectsV2 call.
//
// Checked *before* the bundle logic below, because that logic returns early on
// each of its own failures: a week where both layers broke has to raise both
// alarms, not whichever one is tested first.
async function checkDump(bucket, maxAgeDays) {
  const prefix = process.env.DUMP_PREFIX;
  const minBytes = Number(process.env.MIN_DUMP_BYTES);
  const runs = await s3.send(new ListObjectsV2Command({
    Bucket: bucket,
    Prefix: prefix,
    Delimiter: "/",
  }));
  const dates = (runs.CommonPrefixes ?? [])
    .map((entry) => (entry.Prefix ?? "").slice(prefix.length).replace(/\\/$/, ""))
    .filter((name) => /^\\d{4}-\\d{2}-\\d{2}$/.test(name))
    .sort();
  const latest = dates[dates.length - 1] ?? null;
  const ageDays = latest
    ? Math.floor((Date.now() - Date.parse(latest + "T00:00:00Z")) / DAY_MS)
    : null;

  if (ageDays === null || ageDays > maxAgeDays) {
    await alarm(
      "DiveDay backup: no database dump in " + (ageDays === null ? "ever" : ageDays + " days"),
      "The newest full-cluster dump under " + prefix + " in " + bucket + " is " +
      (latest ?? "absent entirely") + ". The export bundles cannot restore a login " +
      "(user_accounts, account_tokens and calendar_feeds are excluded by design), so without a " +
      "dump the only recovery for those is Neon PITR. Check the diveday-database-dump CodeBuild " +
      "project's most recent build, and that the diveday/database-url-unpooled secret is filled " +
      "in. " +
      "See docs/engineering/backup-and-restore-runbook.md section 2c."
    );
    return { newestDump: latest, dumpAgeDays: ageDays, dumpBytes: null };
  }

  // A dated prefix proves a run started. It does not prove it left anything
  // restorable behind, and until 2026-08-15 nothing anywhere asked: an object
  // truncated to nothing, or overwritten with garbage, read as a fresh dump and
  // this function reported ok. The date is the cheap question and the size is
  // the one that would have caught a real loss, so both get asked.
  //
  // One more ListObjectsV2, over the newest run only, and only once the date
  // check has passed -- a stale dump has already alarmed above and does not
  // need a second alarm saying the same week is broken.
  const contents = await s3.send(new ListObjectsV2Command({
    Bucket: bucket,
    Prefix: prefix + latest + "/",
  }));
  const bytes = (contents.Contents ?? []).reduce((total, entry) => total + (entry.Size ?? 0), 0);

  if (bytes < minBytes) {
    await alarm(
      "DiveDay backup: the newest database dump is too small to be one",
      "The dump under " + prefix + latest + "/ in " + bucket + " totals " + bytes +
      " bytes, below the " + minBytes + " byte floor. A dump of DiveDay's schema is far larger " +
      "than this even with no rows in it, so the object is truncated, empty or overwritten -- " +
      "treat the login-restoring layer as absent for this week. This bucket is NOT versioned, so " +
      "there is no non-current version to fall back on: the newest usable dump is the previous " +
      "run's date prefix, which is a different key and untouched. Check the diveday-database-dump " +
      "CodeBuild project's most recent build first; it is the only writer this bucket has. " +
      "See docs/engineering/backup-and-restore-runbook.md section 2c."
    );
    return { newestDump: latest, dumpAgeDays: ageDays, dumpBytes: bytes };
  }
  console.log(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: "DiveDay/Backups",
        Dimensions: [[]],
        Metrics: [{ Name: "NewestDumpDay" }],
      }],
    },
    NewestDumpDay: Date.parse(latest + "T00:00:00Z") / DAY_MS,
  }));
  return { newestDump: latest, dumpAgeDays: ageDays, dumpBytes: bytes };
}

exports.handler = async () => {
  const bucket = process.env.BUCKET;
  const maxAgeDays = Number(process.env.MAX_AGE_DAYS);

  // Two buckets, one pass. The dump's is read first for the reason above.
  const dump = await checkDump(process.env.DUMP_BUCKET, maxAgeDays);

  const runs = await s3.send(new ListObjectsV2Command({
    Bucket: bucket,
    Prefix: "exports/",
    Delimiter: "/",
  }));
  // Future-dated prefixes are dropped rather than trusted. The newest run is
  // whatever sorts last, so ONE object under exports/2099-01-01/ would pin this
  // check to a run that has not happened: its age is negative, so the staleness
  // arm cannot fire, and it would report ok every Tuesday while the real pass
  // was dead. Reachable by a clock skew or a fat-fingered copy into the bucket,
  // not only by malice -- and the failure mode is total silence, which is the
  // one thing this function exists to prevent.
  const dates = (runs.CommonPrefixes ?? [])
    .map((entry) => (entry.Prefix ?? "").slice("exports/".length).replace(/\\/$/, ""))
    .filter(
      (name) =>
        /^\\d{4}-\\d{2}-\\d{2}$/.test(name) &&
        Date.parse(name + "T00:00:00Z") <= Date.now() + DAY_MS,
    )
    .sort();

  if (dates.length === 0) {
    await alarm(
      "DiveDay backup: no export has ever landed",
      "The bucket " + bucket + " has no exports/<date>/ prefix at all. Either the weekly " +
      "/api/cron/platform-backup pass has never succeeded, or it is writing somewhere else. " +
      "See docs/engineering/backup-and-restore-runbook.md section 2."
    );
    return { status: "never_run", ...dump };
  }

  const latest = dates[dates.length - 1];
  const ageDays = Math.floor((Date.now() - Date.parse(latest + "T00:00:00Z")) / DAY_MS);

  // How many shops that run covered. A prefix that exists but holds nothing is
  // the failure a date check alone would wave through.
  const objects = await s3.send(new ListObjectsV2Command({
    Bucket: bucket,
    Prefix: "exports/" + latest + "/",
  }));
  const bundles = (objects.Contents ?? []).filter((entry) => (entry.Key ?? "").endsWith(".zip"));

  // The run's census, read straight out of the listing above rather than
  // fetched. The pass files one object per run whose KEY carries the numbers --
  // exports/<date>/_run.shops-40.stored-25.failed-0.skipped-15 -- precisely so
  // this function never needs s3:GetObject. That matters: the uploader
  // credential is safe to keep in Vercel because no principal reachable from
  // the app can read a bundle back, and this weekly unattended function is
  // exactly the principal an attacker would want holding GetObject. The format
  // is pinned to src/features/records/backup-export/period.ts by
  // infra/lib/backup-freshness.test.ts -- change one and that test fails until
  // the other agrees.
  //
  // Picked by LastModified rather than by listing order, and this is not a
  // detail. The census key CARRIES the counts, so unlike every other key in
  // this feature it is not deterministic: a same-day re-run with different
  // numbers (a platform retry, a redeploy replaying the tick, an operator
  // invoking by hand -- all expected, see period.ts) writes a SECOND census
  // instead of overwriting the first. Taking the listing's first match would
  // then pick lexicographically, and digits do not sort numerically:
  // "stored-100" sorts before "stored-90". Which run's claim gets checked
  // would be decided by a leading digit.
  const censusEntries = (objects.Contents ?? []).filter((entry) =>
    /_run\\.shops-\\d+\\.stored-\\d+\\.failed-\\d+\\.skipped-\\d+$/.test(entry.Key ?? ""),
  );
  //
  // new Date(...) rather than Date.parse(...): the SDK hands LastModified back as
  // a Date object, and Date.parse takes a string -- it would round-trip through
  // toString() and quietly drop the milliseconds, which are exactly what
  // separates two censuses written seconds apart by a retry.
  const censusKey = censusEntries
    .slice()
    .sort((a, b) => Number(new Date(a.LastModified ?? 0)) - Number(new Date(b.LastModified ?? 0)))
    .map((entry) => entry.Key ?? "")
    .pop();
  const censusMatch = censusKey
    ? /_run\\.shops-(\\d+)\\.stored-(\\d+)\\.failed-(\\d+)\\.skipped-(\\d+)$/.exec(censusKey)
    : null;
  const census = censusMatch
    ? {
        shops: Number(censusMatch[1]),
        stored: Number(censusMatch[2]),
        failed: Number(censusMatch[3]),
        skipped: Number(censusMatch[4]),
      }
    : null;

  if (ageDays > maxAgeDays) {
    await alarm(
      "DiveDay backup: no export in " + ageDays + " days",
      "The newest export in " + bucket + " is " + latest + ", " + ageDays + " days old " +
      "(threshold " + maxAgeDays + "). The weekly pass has missed at least one run. Check the " +
      "diveday-cron-dispatcher log group for /api/cron/platform-backup and the diveday-platform-backup Sentry " +
      "monitor. See docs/engineering/backup-and-restore-runbook.md section 2."
    );
    return { status: "stale", latest, ageDays, bundles: bundles.length, ...dump };
  }

  if (bundles.length === 0) {
    await alarm(
      "DiveDay backup: the newest run stored nothing",
      "The run " + latest + " in " + bucket + " has a prefix but no .zip bundles under it. " +
      "The pass started and stored nothing. See docs/engineering/backup-and-restore-runbook.md section 2."
    );
    return { status: "empty", latest, ageDays, ...dump };
  }

  // A listing caps at 1000 keys and this code never paginates. That is fine
  // today and fails LOUD rather than silent when it stops being fine -- the
  // bundle count would cap at 1000 and trip the shortfall arm below -- but the
  // whole premise of this check is an estate outgrowing a fixed budget, so the
  // truncation says so in its own words rather than arriving as a confusing
  // shortfall alarm one order of magnitude from here.
  if (objects.IsTruncated) {
    await alarm(
      "DiveDay backup: the run prefix no longer fits one listing",
      "The run " + latest + " in " + bucket + " holds more than 1000 objects, so this check " +
      "is reading a truncated page and cannot count the run. Give the freshness check a " +
      "paginating loop. See docs/engineering/backup-and-restore-runbook.md section 2."
    );
    return { status: "truncated", latest, ageDays, bundles: bundles.length, ...dump };
  }

  // Two censuses under one prefix is itself news: the pass writes exactly one
  // per run, so a second means a re-run landed with different counts, and the
  // one being checked below is only the most recent of them.
  if (censusEntries.length > 1) {
    await alarm(
      "DiveDay backup: the newest run has more than one census",
      "The run " + latest + " in " + bucket + " holds " + censusEntries.length + " _run.shops-... " +
      "objects, so the pass ran more than once that day with different results. The most recent " +
      "one is being checked. See docs/engineering/backup-and-restore-runbook.md section 2."
    );
  }

  // A prefix with bundles in it is no longer enough. The two checks below are the
  // blind spot this watchdog had until 2026-08-14: a pass that outgrows its
  // 300-second slot backs up the oldest N shops in a STABLE order and skips the
  // rest, so the same newest-joined shops lose every single week while the bucket
  // looks healthy the whole time (ADR 20260812-platform-backup-runner; the entry
  // that raised it was FU-20260812-backup-watchdog-cannot-see-a-short-run).
  if (!census) {
    await alarm(
      "DiveDay backup: the newest run left no census",
      "The run " + latest + " in " + bucket + " has bundles but no _run.shops-... object. " +
      "The pass writes that after its loop, so a missing one means the run died mid-pass " +
      "(a Vercel timeout, a thrown bootstrap) and an unknown number of shops were never " +
      "reached. Treat the bundle count under that prefix as a floor, not a total. See " +
      "docs/engineering/backup-and-restore-runbook.md section 2."
    );
    return { status: "census_missing", latest, ageDays, bundles: bundles.length, ...dump };
  }

  // Deliberately alarms on ANY skip rather than on a threshold. A skip is not a
  // slow week to ride out: the shop ordering is stable by design, so the shops
  // missed this week are the same ones that will be missed next week and every
  // week after, until the estate stops fitting the slot at all. The fix is
  // operational (page the pass across invocations), so a human has to see it.
  // Deliberately reads stored against shops rather than only checking
  // skipped. A run where 15 of 40 bundles FAIL reports skipped-0 and stores
  // 25, and 25 bundles really are under the prefix -- so a skipped-only
  // condition says "ok" forever while 15 shops have no backup, which is this
  // watchdog's own failure class arriving through the other door. The app side
  // does raise a Sentry message per failed shop, but the stated reason this
  // function exists at all is that every Vercel-side signal shares fate with
  // the pass, so the AWS-side check must not be the one that looks away.
  if (census.stored < census.shops || bundles.length < census.stored) {
    await alarm(
      "DiveDay backup: the newest run did not cover every shop",
      "The run " + latest + " in " + bucket + " reports " + census.shops + " shop(s), " +
      census.stored + " stored, " + census.failed + " failed, " + census.skipped + " skipped, " +
      "and " + bundles.length + " .zip bundle(s) are actually under the prefix. " +
      (census.skipped > 0
        ? "Shops are being SKIPPED: the pass is running out of its 300-second slot before it " +
          "reaches them. The shop order is stable, so the same shops lose every week and will " +
          "keep losing until the pass is paged across several invocations. "
        : "") +
      (census.failed > 0
        ? "Shops FAILED: their bundle could not be built or uploaded. Check the Sentry issues " +
          "tagged backup_shop for which ones and why. "
        : "") +
      (bundles.length < census.stored
        ? "Fewer bundles are present than the pass believes it stored, so PUTs are being " +
          "accepted and not landing. "
        : "") +
      "See docs/engineering/backup-and-restore-runbook.md section 2."
    );
    return {
      status: "incomplete",
      latest,
      ageDays,
      bundles: bundles.length,
      census,
      ...dump,
    };
  }

  console.log(JSON.stringify({
    event: "backup_freshness.ok",
    latest,
    ageDays,
    bundles: bundles.length,
    census,
    ...dump,
  }));
  return { status: "ok", latest, ageDays, bundles: bundles.length, census, ...dump };
};
`),
  });

  // Read-only, and only these two buckets. The watchdog answers "is it
  // there", never "what is in it": no GetObject, so the function that runs
  // unattended every week cannot read a shop's exported waivers -- or a dump,
  // which is worse -- even if its code were changed to try.
  //
  // Two statements rather than one over both ARNs: each names the bucket it
  // is for, so the console and `iam simulate-principal-policy` both answer
  // "which of the two can it see" without reading a list. This is the entire
  // IAM cost of the 2026-08-15 split.
  backupFreshnessCheck.addToRolePolicy(
    new iam.PolicyStatement({
      sid: "ListBackupBundlesOnly",
      actions: ["s3:ListBucket"],
      resources: [backupBucket.bucketArn],
    }),
  );
  backupFreshnessCheck.addToRolePolicy(
    new iam.PolicyStatement({
      sid: "ListDatabaseDumpsOnly",
      actions: ["s3:ListBucket"],
      resources: [databaseDumpBucket.bucketArn],
    }),
  );
  observabilityAlarms.grantPublish(backupFreshnessCheck);

  const backupFreshnessSchedulerRole = new iam.Role(this, "BackupFreshnessSchedulerRole", {
    assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com"),
    description: "Lets EventBridge Scheduler invoke the weekly backup freshness check.",
  });
  backupFreshnessCheck.grantInvoke(backupFreshnessSchedulerRole);

  // Tuesday 06:00 UTC. The pass itself is Monday 05:00 (config/crons.json: 05:07), so this
  // sits a day behind it rather than an hour: a backup that is merely late
  // should not page anyone, and a whole day of slack is what keeps this alarm
  // meaning "a week was missed" rather than "a run was slow".
  new scheduler.CfnSchedule(this, "BackupFreshnessSchedule", {
    name: "diveday-backup-freshness",
    description:
      "Weekly check that the platform backup actually landed in the bucket (S19). Alert-only.",
    flexibleTimeWindow: { mode: "OFF" },
    scheduleExpression: "cron(0 6 ? * TUE *)",
    scheduleExpressionTimezone: "Etc/UTC",
    target: {
      arn: backupFreshnessCheck.functionArn,
      roleArn: backupFreshnessSchedulerRole.roleArn,
      retryPolicy: {
        // A weekly check has a whole week to succeed and nothing downstream
        // depends on its timing, so retry generously rather than losing the
        // week to one transient throttle.
        maximumRetryAttempts: 3,
        maximumEventAgeInSeconds: 3600,
      },
    },
  });

  new cdk.CfnOutput(this, "BackupFreshnessCheckName", {
    value: backupFreshnessCheck.functionName,
    description:
      "Weekly watchdog over the platform backup bucket. Alerts to the observability topic when the newest export is missing, stale, or empty. Invoke it by hand to test: aws lambda invoke --function-name diveday-backup-freshness-check /dev/stdout",
  });

  // 19b. The scheduled routes' clock (issue #3691). Vercel Cron called every
  // `/api/cron/*` route; now one EventBridge Scheduler schedule per entry of
  // config/crons.json invokes one small function, which makes the same bearer
  // request (infra/lib/cron-dispatcher-handler.ts). Hourly and sub-daily
  // schedules stop depending on the hosting plan's cron cap, and the schedule
  // lives beside the alarms that watch it.
  //
  // The function reads one secret, CRON_SECRET, minted here and handed to
  // Vercel through the credentials document. It does not read the app secret
  // seed (S15): that is the root of the session and credential-sealing keys.
  //
  // No retries: a route that half-ran must not run again on a timer. A
  // non-2xx answer fails the invocation, and the Errors alarm below raises it
  // to the observability topic. Cost: the first 14 million scheduler
  // invocations and a million Lambda requests a month are free; this is
  // about 1,200 a month.
  const cronEntries = (
    JSON.parse(
      readFileSync(path.join(__dirname, "..", "..", "..", "config", "crons.json"), "utf8"),
    ) as {
      crons: { path: string; schedule: string }[];
    }
  ).crons;
  const cronDispatcher = new lambda.Function(this, "CronDispatcher", {
    functionName: "diveday-cron-dispatcher",
    runtime: NODEJS_RUNTIME,
    handler: "index.handler",
    // Above the longest route's maxDuration (300 s), below Lambda's ceiling.
    timeout: cdk.Duration.seconds(345),
    logGroup: new logs.LogGroup(this, "CronDispatcherLogs", {
      logGroupName: "/aws/lambda/diveday-cron-dispatcher",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    }),
    environment: {
      APP_ORIGIN: webhookHost,
      CRON_SECRET_ID: cronSecret.secretArn,
    },
    // Scheduler invokes asynchronously, and Lambda would retry a failed
    // invocation twice on its own, re-running a route that half-ran. None.
    retryAttempts: 0,
    maxEventAge: cdk.Duration.minutes(2),
    code: lambda.Code.fromInline(
      bundleLambdaHandler(path.join(__dirname, "..", "cron-dispatcher-handler.ts")),
    ),
  });
  cronSecret.grantRead(cronDispatcher);

  const cronSchedulerRole = new iam.Role(this, "CronSchedulerRole", {
    assumedBy: new iam.ServicePrincipal("scheduler.amazonaws.com").withConditions({
      StringEquals: { "aws:SourceAccount": this.account },
    }),
    description: "Lets EventBridge Scheduler invoke the cron dispatcher.",
  });
  cronDispatcher.grantInvoke(cronSchedulerRole);

  for (const entry of cronEntries) {
    const routeName = entry.path.replace("/api/cron/", "");
    new scheduler.CfnSchedule(this, `CronSchedule-${routeName}`, {
      name: `diveday-cron-${routeName}`,
      description: `Calls ${entry.path} (${entry.schedule} UTC).`,
      flexibleTimeWindow: { mode: "OFF" },
      // Vercel's five-field crontab, as EventBridge's six fields: year added,
      // and day-of-month or day-of-week becomes "?".
      scheduleExpression: eventBridgeCron(entry.schedule),
      scheduleExpressionTimezone: "Etc/UTC",
      target: {
        arn: cronDispatcher.functionArn,
        roleArn: cronSchedulerRole.roleArn,
        input: JSON.stringify({ path: entry.path }),
        retryPolicy: { maximumRetryAttempts: 0 },
      },
    });
  }

  new cloudwatch.Alarm(this, "CronDispatcherErrorsAlarm", {
    alarmName: "diveday-cron-dispatcher-errors",
    alarmDescription:
      "A scheduled route did not answer 2xx, or was not reachable. Read the log group /aws/lambda/diveday-cron-dispatcher for the path and status, then the route's own Sentry issue.",
    metric: cronDispatcher.metricErrors({ period: cdk.Duration.hours(1), statistic: "Sum" }),
    threshold: 1,
    evaluationPeriods: 1,
    comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
    treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
  }).addAlarmAction(alarmAction);
}
