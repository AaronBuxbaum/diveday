#!/usr/bin/env node
/**
 * Move the estate from the region it is in to `PRIMARY_REGION`: the executable half of
 * docs/engineering/region-migration.md. The move is a teardown, not a cutover, because S3
 * bucket and IAM user names are global; the script defaults to an inventory of what it would do.
 *
 * Usage:
 *   node scripts/migrate-region.mjs                      # inventory only
 *   node scripts/migrate-region.mjs --execute            # do it, with prompts
 *   node scripts/migrate-region.mjs --execute --from-step 3
 *
 * `--from <region>` names the region being left.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
  EMAIL_STACK_ID,
  EMAIL_STACK_NAME,
  GLOBAL_STACK_ID,
  MAIN_STACK_ID,
  MAIN_STACK_NAME,
  PRIMARY_REGION,
  SES_REGION,
} from "../config/aws-regions.mjs";
import { ensureAwsLogin } from "./aws-login.mjs";
import {
  mailLeavesWithTheEstate,
  regionFromLocationConstraint,
  settlingKind,
} from "./migrate-region-rules.mjs";
import { orphansFrom, templateFileNameFor } from "./stack-orphans.mjs";
import { readBounded, runBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDirectory, "..");

/**
 * The buckets the old main stack owns. `retained` marks the ones CloudFormation deliberately
 * leaves behind; versioning is not recorded because `emptyBucket` sweeps versions
 * unconditionally. A name alone does not make a bucket old (the new estate reuses the names),
 * so step 0 asks S3 for its region. `mail` marks the email stack's bucket.
 */
const OLD_BUCKETS = [
  { name: "diveday-vrt", retained: false },
  { name: "diveday-backups", retained: true },
  { name: "diveday-database-dumps", retained: true },
  { name: "diveday-media", retained: true },
  { name: "diveday-inbound-mail", retained: true, mail: true },
];

/** The receipt rule set the email stack creates; its home, SES_INBOUND_RULE_SET_NAME in infra/lib/stack-config.ts, is TypeScript. */
const INBOUND_RULE_SET_NAME = "diveday-inbound";

/**
 * Secrets that outlive the stack that owned them. The first two are scheduled for deletion
 * with a recovery window, so the old region keeps serving the dead estate's credentials until
 * they are purged. The third is RETAIN and holds a value a human typed, so it is deleted with
 * a recovery window.
 */
const OLD_SECRETS = [
  { id: "diveday/env", purge: true },
  { id: "diveday/app-secret-seed", purge: true },
  { id: "diveday/database-url-unpooled", purge: false },
];

/** IAM user names the new stack has to be able to create. Global, so they collide. */
const GLOBAL_USER_NAMES = [
  "diveday-ses-sender",
  "diveday-media-uploader",
  "diveday-backup-uploader",
  "diveday-sns-sms-sender",
  "diveday-cloudwatch-log-shipper",
  "diveday-places-lookup",
  "cdk-deployer",
  "reg-suit-bot",
];

const parameters = process.argv.slice(2);
const execute = parameters.includes("--execute");
const flagValue = (flag, fallback) => {
  const index = parameters.indexOf(flag);
  return index >= 0 ? parameters[index + 1]?.trim() : fallback;
};
const oldRegion = flagValue("--from", "us-east-2");
const fromStep = Number(flagValue("--from-step", "1"));
const confirmedAccount = flagValue("--confirm-account", undefined);
// Separate from --confirm-account: that asserts which account and must not authorize a mass delete.
const confirmedTeardown = flagValue("--confirm-teardown", undefined);

if (!/^[a-z]{2}-[a-z]+-\d$/.test(oldRegion)) {
  console.error(`--from must be an AWS region name; got "${oldRegion}".`);
  process.exit(2);
}
if (oldRegion === PRIMARY_REGION) {
  console.error(
    `Nothing to migrate: --from and PRIMARY_REGION are both ${PRIMARY_REGION}. ` +
      "Change PRIMARY_REGION in config/aws-regions.mjs first, and read " +
      "docs/engineering/region-migration.md before you do.",
  );
  process.exit(2);
}
if (!Number.isInteger(fromStep) || fromStep < 1 || fromStep > 5) {
  console.error("--from-step must be a step number between 1 and 5.");
  process.exit(2);
}

const awsEnvironment = { ...process.env };
// The administrator profile, never an ambient deployer key: the deployer cannot delete stacks and buckets.
awsEnvironment.AWS_PROFILE ||= "diveday-admin";
delete awsEnvironment.AWS_ACCESS_KEY_ID;
delete awsEnvironment.AWS_SECRET_ACCESS_KEY;
delete awsEnvironment.AWS_SESSION_TOKEN;
// Only so a profile with no region does not fail with the CLI's NoRegion error; every call passes `--region`.
awsEnvironment.AWS_DEFAULT_REGION = PRIMARY_REGION;

const log = (line) => console.log(line);

/** One bounded AWS CLI call that is allowed to fail, returning stdout or null. */
function awsMaybe(args) {
  try {
    return readBounded("aws", args, {
      encoding: "utf8",
      env: awsEnvironment,
      stdio: "pipe",
      timeoutMs: SUBPROCESS_TIMEOUTS.awsApi,
    });
  } catch {
    // Swallowed: a missing thing is the answer, and the error text can carry an ARN.
    return null;
  }
}

/** One bounded AWS CLI call that must succeed. */
function aws(args, timeoutMs = SUBPROCESS_TIMEOUTS.awsApi) {
  return readBounded("aws", args, {
    encoding: "utf8",
    env: awsEnvironment,
    stdio: "pipe",
    timeoutMs,
  });
}

/** A stack's status in one region, or null when there is no such stack. */
function stackStatus(stackName, region) {
  const status = awsMaybe([
    "cloudformation",
    "describe-stacks",
    "--stack-name",
    stackName,
    "--region",
    region,
    "--query",
    "Stacks[0].StackStatus",
    "--output",
    "text",
  ]);
  return status === null ? null : status.trim();
}

function bucketExists(name) {
  // No `--region`: the name is global, and the wrong region answers a redirect, not a 404.
  return awsMaybe(["s3api", "head-bucket", "--bucket", name]) !== null;
}

/**
 * The region a bucket lives in, or null when S3 would not say. A name answering `head-bucket`
 * says only that somebody holds it, so every bucket delete is gated on this naming the region
 * being cleared; a bucket it cannot place is never touched.
 */
function bucketRegion(name) {
  const raw = awsMaybe(["s3api", "get-bucket-location", "--bucket", name, "--output", "json"]);
  if (raw === null) return null;
  try {
    return regionFromLocationConstraint(JSON.parse(raw || "{}").LocationConstraint);
  } catch {
    return null;
  }
}

function userExists(name) {
  return awsMaybe(["iam", "get-user", "--user-name", name, "--output", "text"]) !== null;
}

function secretExists(id, region) {
  return (
    awsMaybe([
      "secretsmanager",
      "describe-secret",
      "--secret-id",
      id,
      "--region",
      region,
      "--query",
      "Name",
      "--output",
      "text",
    ]) !== null
  );
}

/**
 * Empty a bucket, versions and delete markers included. Not `aws s3 rm --recursive`: on a
 * versioned bucket it writes delete markers and every object survives as a non-current
 * version, so `delete-bucket` still answers BucketNotEmpty.
 */
function emptyBucket(name) {
  // One page at a time, re-listing after each delete, bounded by the round cap below.
  // No `--query`: the response is a hash of `Versions` and `DeleteMarkers`, and a JMESPath
  // flatten over it matched nothing; extracting here is covered by a test. Both lists matter:
  // a bucket holding only delete markers is not empty. An unversioned bucket answers with
  // `Versions` alone, each with VersionId "null", which `delete-objects` accepts.
  for (let round = 0; round < 1000; round += 1) {
    const listed = aws([
      "s3api",
      "list-object-versions",
      "--bucket",
      name,
      "--max-items",
      "500",
      "--output",
      "json",
    ]);
    const page = JSON.parse(listed || "{}");
    const objects = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].map(
      ({ Key, VersionId }) => ({ Key, VersionId }),
    );
    if (objects.length === 0) return;
    aws([
      "s3api",
      "delete-objects",
      "--bucket",
      name,
      "--region",
      oldRegion,
      "--delete",
      JSON.stringify({ Objects: objects, Quiet: true }),
    ]);
  }
  throw new Error(`Gave up emptying ${name} after 1000 rounds. Something is still writing to it.`);
}

/** Poll a stack until it is gone, with a deadline: a CloudFront delete runs past the CLI waiter's ceiling. */
async function waitForStackDeletion(stackName, region, deadlineMs = 45 * 60_000) {
  const started = Date.now();
  let lastStatus = "";
  while (Date.now() - started < deadlineMs) {
    const status = awsMaybe([
      "cloudformation",
      "describe-stacks",
      "--stack-name",
      stackName,
      "--region",
      region,
      "--query",
      "Stacks[0].StackStatus",
      "--output",
      "text",
    ]);
    if (status === null) return;
    const trimmed = status.trim();
    if (trimmed !== lastStatus) {
      lastStatus = trimmed;
      log(`  ${stackName}: ${trimmed}`);
    }
    if (trimmed === "DELETE_FAILED") {
      throw new Error(
        `${stackName} is DELETE_FAILED. Open the stack's events in the console: a resource ` +
          "refused deletion, and the usual cause is a bucket that still has objects in it.",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  throw new Error(
    `${stackName} was still deleting after ${Math.round(deadlineMs / 60_000)} minutes. ` +
      "Check its events rather than re-running blind.",
  );
}

/** The most recent failure reasons CloudFormation recorded for a stack; `pnpm()` inherits stdio, so deploy output is not visible here. */
function recentFailureReasons(stackName, region) {
  // No `--query` or `--max-items`: both change the printed shape (the paginator wraps the result).
  const raw = awsMaybe([
    "cloudformation",
    "describe-stack-events",
    "--stack-name",
    stackName,
    "--region",
    region,
    "--output",
    "json",
  ]);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    return (parsed?.StackEvents ?? [])
      .map((event) => event?.ResourceStatusReason)
      .filter((reason) => typeof reason === "string");
  } catch {
    // `null`, not `[]`: "could not find out" differs from "there was nothing".
    return null;
  }
}

/**
 * Whether a deploy failed because AWS has not caught up with a bucket just deleted or
 * recreated, and which way (`settlingKind` in scripts/migrate-region-rules.mjs). After a
 * delete `head-bucket` answers 404 while `create-bucket` answers 409, and SES can keep placing
 * a recreated bucket in its old region; the only test is to try again later.
 */
function settlingFailure(stackName, region) {
  const reasons = recentFailureReasons(stackName, region);
  if (reasons === null) {
    log("  Could not read the stack's events, so could not tell why the deploy failed.");
    return null;
  }
  return settlingKind(reasons);
}

/** Statuses that mean a real, deployed stack: an update, whose log groups are its own. */
const DEPLOYED_STACK_STATUSES = new Set([
  "CREATE_COMPLETE",
  "UPDATE_COMPLETE",
  "UPDATE_ROLLBACK_COMPLETE",
  "IMPORT_COMPLETE",
  "IMPORT_ROLLBACK_COMPLETE",
]);

/**
 * Statuses that mean a create that never landed: the stack holds no resources and delete is
 * the only legal operation. `REVIEW_IN_PROGRESS` is left behind when a new stack's change set
 * fails validation, as "log group already exists" does.
 */
const UNLANDED_STACK_STATUSES = new Set([
  "ROLLBACK_COMPLETE",
  "CREATE_FAILED",
  "REVIEW_IN_PROGRESS",
]);

/**
 * Clear the way for `stackId` to be created as `stackName` in `region`: delete
 * a stack a failed create left behind, then sweep what that create orphaned.
 * A deployed stack is left alone -- the deploy is an update.
 */
async function prepareForCreate(stackId, stackName, region) {
  const trimmed = stackStatus(stackName, region);

  if (trimmed !== null && DEPLOYED_STACK_STATUSES.has(trimmed)) return { bucketsFreed: 0 };

  if (trimmed !== null && UNLANDED_STACK_STATUSES.has(trimmed)) {
    log(
      `  ${stackName} is ${trimmed}, which holds no resources and cannot be updated. Deleting it.`,
    );
    aws(["cloudformation", "delete-stack", "--stack-name", stackName, "--region", region]);
    await waitForStackDeletion(stackName, region);
  } else if (trimmed !== null) {
    // Every remaining status is in flight or unknown: stop rather than guess "healthy".
    throw new Error(
      `${stackName} in ${region} is ${trimmed}, which this script does not know how to prepare. ` +
        "Wait for any operation in flight to finish, or delete the stack by hand, then re-run.",
    );
  }

  // No stack stands in the way, so nothing owns these names and anything holding one is debris.
  return deleteWhatTheLastCreateLeft(stackId, region);
}

/**
 * Delete what a rolled-back create leaves behind. Every log group here has a fixed name, and
 * Lambda recreates `/aws/lambda/<function>` groups after CloudFormation deletes them during a
 * rollback, so the next create fails "already exists". The names come from the synthesized
 * template, not a list (two do not carry the word diveday).
 *
 * Safe only because it is called when no stack for `stackId` stands in `region`. A bucket is
 * deleted only when S3 puts it in `region`; one anywhere else is refused with its region named.
 */
function deleteWhatTheLastCreateLeft(stackId, region) {
  // The override exists for tests: the cloud assembly is read relative to the repository.
  const assemblyDirectory = process.env.DIVEDAY_CDK_OUT || join(repoRoot, "cdk.out");
  const templatePath = join(assemblyDirectory, templateFileNameFor(stackId));
  let template;
  try {
    runBounded("pnpm", ["infra:synth", stackId, "--quiet"], {
      cwd: repoRoot,
      env: awsEnvironment,
      stdio: "ignore",
      timeoutMs: SUBPROCESS_TIMEOUTS.cdkSynth,
    });
    template = JSON.parse(readFileSync(templatePath, "utf8"));
  } catch (error) {
    log(`  Could not read ${templatePath} to find what the last create left behind.`);
    log(`  Reason: ${error instanceof Error ? error.message : String(error)}`);
    log("  If the deploy fails saying something already exists, delete it and re-run.");
    return { bucketsFreed: 0 };
  }

  const { logGroups, buckets, secrets, unresolved, unsupportedRetained } = orphansFrom(template, {
    account,
    region,
  });
  for (const value of unresolved) {
    log(`  Could not work out one resource's name from the template: ${JSON.stringify(value)}`);
    log("  If the deploy fails saying it already exists, delete it and re-run.");
  }
  for (const { id, type } of unsupportedRetained) {
    log(`  ${id} is a retained ${type}, which this does not know how to remove.`);
    log("  A rolled-back create keeps it, and the next create will fail on its name.");
  }

  const deleted = [];
  const absent = [];
  const failed = [];

  /** Delete one thing, telling "was not there" apart from "was refused". */
  const remove = (label, exists, doDelete) => {
    // Asked first: `awsMaybe` returns null for both "refused" and "not there".
    if (exists() === false) {
      absent.push(label);
      return;
    }
    try {
      doDelete();
      deleted.push(label);
      log(`  Deleted ${label}`);
    } catch (error) {
      const reason = String(error?.stderr ?? "") + String(error?.message ?? error);
      if (reason.includes("ResourceNotFoundException") || reason.includes("NoSuchBucket")) {
        absent.push(label);
        return;
      }
      failed.push({ label, reason: reason.trim().split("\n").at(-1) ?? "no reason given" });
    }
  };

  // Buckets before log groups: S3 takes minutes to free a name, so the earliest delete gives step 3 the best chance.
  for (const name of secrets) {
    remove(
      `secret ${name}`,
      () => secretExists(name, region),
      () =>
        // Purged, not scheduled: a secret in its recovery window still holds its name.
        aws([
          "secretsmanager",
          "delete-secret",
          "--secret-id",
          name,
          "--region",
          region,
          "--force-delete-without-recovery",
        ]),
    );
  }

  for (const name of buckets) {
    remove(
      `bucket ${name}`,
      () => bucketExists(name),
      () => {
        const where = bucketRegion(name);
        if (where !== region) {
          throw new Error(
            `the name is held in ${where ?? "a region S3 would not name"}, not ${region}, so it is not this create's to delete. Find out who owns it.`,
          );
        }
        emptyBucket(name);
        aws(["s3api", "delete-bucket", "--bucket", name, "--region", region]);
      },
    );
  }

  for (const name of logGroups) {
    remove(
      `log group ${name}`,
      () => {
        const listed = awsMaybe([
          "logs",
          "describe-log-groups",
          "--log-group-name-prefix",
          name,
          "--region",
          region,
          "--query",
          "logGroups[].logGroupName",
          "--output",
          "text",
        ]);
        // `--log-group-name-prefix` is a prefix match, so an exact comparison decides.
        return listed === null ? null : listed.split(/\s+/).includes(name);
      },
      () => aws(["logs", "delete-log-group", "--log-group-name", name, "--region", region]),
    );
  }

  const total = secrets.length + buckets.length + logGroups.length;
  log(
    `  Left by the last create: ${deleted.length} deleted, ${absent.length} already gone, ${failed.length} refused, of ${total} names this stack claims.`,
  );
  const bucketsFreed = deleted.filter((label) => label.startsWith("bucket ")).length;

  if (failed.length > 0) {
    // Thrown, not warned: each is a name the deploy is about to create.
    throw new Error(
      `Could not remove ${failed.length} thing(s) the last create left behind, and the deploy will fail on them:\n` +
        failed.map(({ label, reason }) => `  ${label}: ${reason}`).join("\n"),
    );
  }

  return { bucketsFreed };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pnpm(args, timeoutMs) {
  const result = runBounded("pnpm", args, {
    cwd: repoRoot,
    env: awsEnvironment,
    stdio: "inherit",
    timeoutMs,
  });
  if (result.status !== 0) throw new Error(`\`pnpm ${args.join(" ")}\` failed.`);
}

/** Deploy one stack that may be a create, retrying only the failures that are AWS catching up; each attempt starts with `prepareForCreate`. */
async function deployCreatingStack(stackId, stackName, region) {
  // Overridable for tests only.
  const settleMs = Number(process.env.DIVEDAY_BUCKET_SETTLE_MS || 5 * 60_000);
  const attempts = 7;
  for (let attempt = 1; ; attempt += 1) {
    const { bucketsFreed } = await prepareForCreate(stackId, stackName, region);
    // Wait when the sweep just deleted a bucket: S3 frees the name minutes later.
    if (bucketsFreed > 0) {
      log(
        `  Waiting ${Math.round(settleMs / 1000)}s before deploying: S3 frees a deleted bucket name minutes after the delete, and ${bucketsFreed} of them went just now.`,
      );
      await sleep(settleMs);
    }
    try {
      pnpm(["infra:deploy", stackId, "--require-approval", "never"], SUBPROCESS_TIMEOUTS.cdkDeploy);
      return;
    } catch (error) {
      const kind = settlingFailure(stackName, region);
      if (kind === null) throw error;
      if (attempt >= attempts) {
        throw new Error(
          `${stackName} still cannot create its buckets after ` +
            `${Math.round((attempts * settleMs) / 60_000)} minutes of waiting for AWS to catch up ` +
            "with the buckets deleted and recreated in this migration. That usually takes minutes; " +
            "this is longer than that, so read the stack events rather than waiting further.",
        );
      }
      log("");
      log(
        kind === "ses-bucket-region"
          ? `  SES still places the inbound mail bucket in the region it just left -- the create was refused as "not in the same region as your Amazon SES configuration". Waiting and retrying (attempt ${attempt} of ${attempts}).`
          : `  S3 has not freed the bucket names yet -- create answered 409 while head-bucket says the names are gone. Waiting and retrying (attempt ${attempt} of ${attempts}).`,
      );
      await sleep(settleMs);
    }
  }
}

/**
 * Take the old email stack down, receipt rule set first: CloudFormation cannot delete an
 * active rule set. Deactivation is region-wide, so it happens only when the active set is ours.
 */
async function tearDownOldEmailStack(region) {
  const active = JSON.parse(
    aws(["ses", "describe-active-receipt-rule-set", "--region", region, "--output", "json"]) ||
      "{}",
  );
  const activeName = active?.Metadata?.Name ?? null;
  if (activeName === INBOUND_RULE_SET_NAME) {
    log(`  deactivating receipt rule set ${INBOUND_RULE_SET_NAME} in ${region}...`);
    aws(["ses", "set-active-receipt-rule-set", "--region", region]);
  } else if (activeName !== null) {
    log(`  the active receipt rule set in ${region} is ${activeName}, not ours; leaving it on.`);
  }
  log(`  deleting stack ${EMAIL_STACK_NAME} in ${region}...`);
  aws(["cloudformation", "delete-stack", "--stack-name", EMAIL_STACK_NAME, "--region", region]);
  await waitForStackDeletion(EMAIL_STACK_NAME, region);
}

/**
 * Ask before something irreversible. `--confirm-teardown <region>` is the non-interactive
 * escape hatch and must name the region; it applies only when there is no terminal, so a run
 * with one always gets the prompt.
 */
async function confirm(question, expected) {
  if (!stdin.isTTY || !stdout.isTTY) {
    if (confirmedTeardown === expected) return;
    throw new Error(
      `Refusing to delete anything non-interactively. Re-run in a terminal, or pass --confirm-teardown ${expected}.`,
    );
  }
  const terminal = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await terminal.question(question);
    if (answer.trim() !== expected) throw new Error("Cancelled: confirmation did not match.");
  } finally {
    terminal.close();
  }
}

// --- Sign in and pin the account ------------------------------------------

try {
  ensureAwsLogin({ environment: awsEnvironment, interactive: !process.env.CI });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const identity = JSON.parse(aws(["sts", "get-caller-identity", "--output", "json"]) || "{}");
const account = identity.Account?.trim();
if (!/^\d{12}$/.test(account ?? "")) {
  console.error("AWS STS did not return a valid 12-digit caller account.");
  process.exit(1);
}
if (confirmedAccount !== undefined && confirmedAccount !== account) {
  console.error(
    `Refusing to run against account ${account}; --confirm-account is ${confirmedAccount}.`,
  );
  process.exit(1);
}

// --- Step 0: inventory -----------------------------------------------------

log("");
log(`DiveDay region migration: ${oldRegion} -> ${PRIMARY_REGION}`);
log(`Account ${account}, as ${identity.Arn ?? "unknown"}`);
log("");

// Whether the email stack is part of this move: when SES_REGION is the region being left, mail stays and nothing below may touch it.
const mailMoves = mailLeavesWithTheEstate({ oldRegion, sesRegion: SES_REGION });

// The stacks this migration builds. Either existing means step 1 already ran, and step 1 finds the old estate by global name, which would then be the new estate's.
const newStacks = [
  { name: MAIN_STACK_NAME, region: PRIMARY_REGION },
  ...(mailMoves ? [{ name: EMAIL_STACK_NAME, region: SES_REGION }] : []),
]
  .map((stack) => ({ ...stack, status: stackStatus(stack.name, stack.region) }))
  .filter((stack) => stack.status !== null);

const oldStackPresent = stackStatus(MAIN_STACK_NAME, oldRegion) !== null;
const oldEmailStackPresent = mailMoves && stackStatus(EMAIL_STACK_NAME, oldRegion) !== null;

// A bucket is old only when S3 puts it in --from; a same-named bucket elsewhere is reported and never touched.
const oldBucketNames = OLD_BUCKETS.filter((bucket) => mailMoves || !bucket.mail);
const bucketsHeld = oldBucketNames
  .filter((bucket) => bucketExists(bucket.name))
  .map((bucket) => ({ ...bucket, region: bucketRegion(bucket.name) }));
const bucketsPresent = bucketsHeld.filter((bucket) => bucket.region === oldRegion);
const bucketsElsewhere = bucketsHeld.filter((bucket) => bucket.region !== oldRegion);
const secretsPresent = OLD_SECRETS.filter((secret) => secretExists(secret.id, oldRegion));
const usersPresent = GLOBAL_USER_NAMES.filter((name) => userExists(name));

const describeElsewhere = (bucket) => `${bucket.name} (${bucket.region ?? "region unknown"})`;

log("What is there now:");
log(`  stack ${MAIN_STACK_NAME} in ${oldRegion}: ${oldStackPresent ? "present" : "already gone"}`);
if (mailMoves) {
  log(
    `  stack ${EMAIL_STACK_NAME} in ${oldRegion}: ${oldEmailStackPresent ? "present" : "already gone"}`,
  );
} else {
  log(`  stack ${EMAIL_STACK_NAME}: mail stays in ${SES_REGION}, so it is not part of this move`);
}
log(
  `  buckets in ${oldRegion}: ${
    bucketsPresent.length === 0 ? "none" : bucketsPresent.map((b) => b.name).join(", ")
  }`,
);
if (bucketsElsewhere.length > 0) {
  log(
    `  same-named buckets elsewhere, left alone: ${bucketsElsewhere.map(describeElsewhere).join(", ")}`,
  );
}
log(
  `  secrets readable in ${oldRegion}: ${
    secretsPresent.length === 0 ? "none" : secretsPresent.map((s) => s.id).join(", ")
  }`,
);
log(
  `  IAM users holding a global name: ${
    usersPresent.length === 0 ? "none" : usersPresent.join(", ")
  }`,
);
for (const stack of newStacks) {
  log(`  new estate: ${stack.name} in ${stack.region} is ${stack.status}`);
}
log("");

if (!execute) {
  log("This was an inventory. Nothing has been changed.");
  log("");
  if (newStacks.length > 0) {
    log("The new estate already exists, so step 1 will refuse. Resume with --from-step 3.");
    log("");
  }
  log("If that list is what you expect to lose, re-run with --execute.");
  log("Read docs/engineering/region-migration.md first -- in particular, this");
  log("deletes the visual-regression baselines, every backup bundle, every");
  log("database dump and every media object in the old region. It is written");
  log("for a pre-pilot estate and it is the wrong tool for any other kind.");
  process.exit(0);
}

// --- The destructive run ---------------------------------------------------

log(`Starting at step ${fromStep} of 5.`);
log("");

// Refused before the prompt: step 1 against a built new estate is only destruction.
if (fromStep <= 1 && newStacks.length > 0) {
  console.error(
    `Refusing to run step 1: the new estate already exists (${newStacks
      .map((stack) => `${stack.name} in ${stack.region} is ${stack.status}`)
      .join("; ")}).`,
  );
  console.error(
    "Step 1 identifies the old estate by global name, and the new stacks hold those names now: it would empty and delete the new estate's buckets and then stop on its IAM users.",
  );
  console.error(
    `Resume with --from-step 3 (or --from-step 4 once ${MAIN_STACK_NAME} has deployed). Whatever is left in ${oldRegion} is step 5's last check.`,
  );
  process.exit(1);
}

try {
  if (fromStep <= 1) {
    log("Step 1/5: tear down the old estate.");
    if (bucketsPresent.length > 0 || oldStackPresent || oldEmailStackPresent) {
      await confirm(
        `This permanently deletes the above from ${oldRegion}. Type ${oldRegion} to continue: `,
        oldRegion,
      );
    }

    // Emptied before the stack deletion: diveday-vrt is DESTROY with no autoDeleteObjects, so a non-empty bucket fails the stack half-way.
    for (const bucket of bucketsPresent) {
      log(`  emptying ${bucket.name}...`);
      emptyBucket(bucket.name);
    }

    if (oldStackPresent) {
      log(`  deleting stack ${MAIN_STACK_NAME} in ${oldRegion} (CloudFront makes this slow)...`);
      aws([
        "cloudformation",
        "delete-stack",
        "--stack-name",
        MAIN_STACK_NAME,
        "--region",
        oldRegion,
      ]);
      await waitForStackDeletion(MAIN_STACK_NAME, oldRegion);
    }

    // Before the retained buckets: the email stack retains diveday-inbound-mail, swept below once the stack is gone.
    if (oldEmailStackPresent) await tearDownOldEmailStack(oldRegion);

    // Retained by design; deleted here because the global name must be free.
    for (const bucket of bucketsPresent.filter((candidate) => candidate.retained)) {
      // Asked again: only a bucket S3 still puts in the old region is deleted.
      if (bucketRegion(bucket.name) !== oldRegion) continue;
      log(`  deleting bucket ${bucket.name}...`);
      // Emptied again: SES can receive mail into diveday-inbound-mail while the stack deletes.
      emptyBucket(bucket.name);
      aws(["s3api", "delete-bucket", "--bucket", bucket.name, "--region", oldRegion]);
    }

    // Purged rather than scheduled, so the old region cannot serve the old credentials.
    for (const secret of secretsPresent) {
      log(`  ${secret.purge ? "purging" : "deleting"} secret ${secret.id}...`);
      aws([
        "secretsmanager",
        "delete-secret",
        "--secret-id",
        secret.id,
        "--region",
        oldRegion,
        ...(secret.purge
          ? ["--force-delete-without-recovery"]
          : ["--recovery-window-in-days", "7"]),
      ]);
    }

    // A name still in the old region is unfinished business; one held elsewhere belongs to something this script does not know, and is never deleted.
    const remaining = oldBucketNames
      .filter((bucket) => bucketExists(bucket.name))
      .map((bucket) => ({ ...bucket, region: bucketRegion(bucket.name) }));
    const stillInOld = remaining.filter((bucket) => bucket.region === oldRegion);
    const heldElsewhere = [
      ...remaining.filter((bucket) => bucket.region !== oldRegion).map(describeElsewhere),
      // IAM has no region to ask.
      ...GLOBAL_USER_NAMES.filter((name) => userExists(name)).map((name) => `IAM user ${name}`),
    ];
    const problems = [];
    if (stillInOld.length > 0) {
      problems.push(
        `Still taken in ${oldRegion}, so the next deploy would fail part-way: ${stillInOld
          .map((bucket) => `bucket ${bucket.name}`)
          .join(
            ", ",
          )}. Re-run step 1 -- it only deletes what is in ${oldRegion} -- and read the error it stops on.`,
      );
    }
    if (heldElsewhere.length > 0) {
      problems.push(
        `Still taken by something outside ${oldRegion}: ${heldElsewhere.join(", ")}. No stack of the old estate owns these, so this script will not touch them. Stop and find out what does before going further. If it is a part-built new estate in ${PRIMARY_REGION}, resume with --from-step 3, which sweeps what a rolled-back create left.`,
      );
    }
    if (problems.length > 0) throw new Error(problems.join("\n\n"));
    // Free is not the same as creatable; the deploy in step 3 waits and retries.
    log("  the global names answer as gone. S3 can take a few more minutes to");
    log("  let them be created again; step 3 waits for that if it has to.");
  }

  if (fromStep <= 2) {
    log("");
    log(`Step 2/5: bootstrap every region in the registry.`);
    pnpm(["infra:bootstrap", "--confirm-account", account], SUBPROCESS_TIMEOUTS.cdkDeploy);
  }

  if (fromStep <= 3) {
    log("");
    log(`Step 3/5: deploy ${MAIN_STACK_ID} alone, to widen the deploy grants.`);
    log("  Its own per-region grants come from this stack, so nothing else can");
    log("  be deployed or diffed until it has landed once.");
    // Retried on settling failures only: S3 frees a deleted bucket's name minutes later.
    await deployCreatingStack(MAIN_STACK_ID, MAIN_STACK_NAME, PRIMARY_REGION);
  }

  if (fromStep <= 4) {
    log("");
    log(
      `Step 4/5: deploy ${EMAIL_STACK_ID}, then ${MAIN_STACK_ID}, ${EMAIL_STACK_ID} and ${GLOBAL_STACK_ID}.`,
    );
    // The email stack first, through the same sweep-wait-retry as step 3.
    await deployCreatingStack(EMAIL_STACK_ID, EMAIL_STACK_NAME, SES_REGION);
    pnpm(["infra:deploy", "--require-approval", "never"], SUBPROCESS_TIMEOUTS.cdkDeploy);
  }
} catch (error) {
  console.error("");
  console.error(error instanceof Error ? error.message : String(error));
  console.error("");
  console.error(
    "Nothing after the failing step has run. Fix it, then re-run with --from-step <n>.",
  );
  process.exit(1);
}

// --- Step 5: what a script cannot do --------------------------------------

log("");
log("Step 5/5: what is left, and none of it is automatable.");
log("");
log(`  1. DNS, from the ${EMAIL_STACK_ID} outputs. New region means new DKIM tokens,`);
log("     and both MX records name the region. Each MX is a delete-then-add:");
log("     SES refuses the MAIL FROM setup outright if the subdomain has two.");
log("     The post-deploy wizard offers the adds and will refuse to create a");
log("     second MX beside a stale one.");
log("");
log(`  2. Activate the receipt rule set in ${PRIMARY_REGION}:`);
log(
  `     aws ses set-active-receipt-rule-set --rule-set-name diveday-inbound --region ${PRIMARY_REGION}`,
);
log("");
log(`  3. File the SES production-access request in ${PRIMARY_REGION}. Fresh sandbox,`);
log("     fresh case. See docs/engineering/ses-email-runbook.md for the case text.");
log("");
log(`  4. Start the SMS registrations in ${PRIMARY_REGION}: sandbox exit, spend limit,`);
log("     origination identity. The 10DLC vetting is measured in weeks, so this");
log("     is the one to start today rather than when a shop needs a text.");
log("");
log("  5. Confirm three alarm subscription emails, one per alarm topic. The");
log("     links expire after three days.");
log("");
log("  6. Check the address card: Amazon Location's Places API is not served in");
log("     every region, and an unserved one fails in DNS with nothing to read.");
log(`     aws geo-places search-text --query-text test --region ${PRIMARY_REGION}`);
log("");
log("  7. Redeploy the app. Every AWS credential is new, and so are");
log("     RUM_APP_MONITOR_ID and MEDIA_PUBLIC_URL_BASE.");
log("");
log(`  8. Check ${oldRegion} is actually empty: log groups outside a stack and`);
log("     console-created alarms survive a stack deletion and still cost money.");
log(`     aws cloudformation list-stacks --region ${oldRegion}`);
log(`     Expect the CDK bootstrap stack and ${GLOBAL_STACK_ID}, and nothing else.`);
log("");
log("The full version of all seven is docs/engineering/region-migration.md.");

if (!existsSync(join(repoRoot, "docs", "engineering", "region-migration.md"))) {
  log("");
  log("(That runbook is missing from this checkout, which means this script is");
  log(" newer than the tree it is running in. Check you are on the right branch.)");
}
