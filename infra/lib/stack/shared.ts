import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as lambda from "aws-cdk-lib/aws-lambda";
import {
  EMAIL_STACK_NAME,
  GLOBAL_STACK_NAME,
  MAIN_STACK_NAME,
  PRIMARY_REGION,
  ROUTE53_METRICS_REGION,
  SES_REGION,
} from "../stack-config";

/**
 * The three CloudFormation stacks this app deploys, each in the region it
 * actually lives in.
 *
 * A function rather than a constant because it needs the stack's partition and
 * account, and one function rather than two lists because both the deployer
 * user (S5) and the two CI roles (S18) have to name exactly these and nothing
 * else. An unscoped `stack/*` would let any of the three reach every
 * CloudFormation stack in the account -- including stacks this repository does
 * not own, whose outputs nobody here audits, and S4's incident is the record of
 * what a stack output can turn out to contain.
 */
export function cdkStackArnsFor(partition: string, account: string): string[] {
  return [
    `arn:${partition}:cloudformation:${PRIMARY_REGION}:${account}:stack/${MAIN_STACK_NAME}/*`,
    `arn:${partition}:cloudformation:${SES_REGION}:${account}:stack/${EMAIL_STACK_NAME}/*`,
    `arn:${partition}:cloudformation:${ROUTE53_METRICS_REGION}:${account}:stack/${GLOBAL_STACK_NAME}/*`,
  ];
}

/** The credential hand-off document. Slash-separated for the `diveday/*` secret namespace. */
// aws-cdk-lib has no Node 26 constant yet; Lambda's Node 26 runtime is a public preview.
// Swap this for the library's constant when it names one.
export const NODEJS_RUNTIME = new lambda.Runtime("nodejs26.x", lambda.RuntimeFamily.NODEJS, {
  supportsInlineCode: true,
});
export const CREDENTIALS_SECRET_NAME = "diveday/env";
/** What the app itself reads, and nothing else: no deployer key and no seed. */
export const APP_SETTINGS_SECRET_NAME = "diveday/app-settings";
export const WEB_STACK_NAME = "diveday-web";
export const APP_SECRET_SEED_NAME = "diveday/app-secret-seed";

/**
 * A five-field crontab (as config/crons.json and Sentry spell it) as an
 * EventBridge six-field expression: a year is added, and whichever of
 * day-of-month and day-of-week is "*" becomes "?" (both cannot be set).
 */
export function eventBridgeCron(crontab: string): string {
  const [minute, hour, dayOfMonth, month, dayOfWeek] = crontab.trim().split(/\s+/);
  if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) {
    throw new Error(`not a five-field crontab: ${crontab}`);
  }
  // A crontab's Sunday is 0 or 7; EventBridge counts Sunday as 1 through Saturday as 7. A range
  // that ends in 7 becomes `a-6,0` first, so it never turns into a backwards range.
  const weekday = dayOfWeek
    .split(",")
    .map((part) => part.replace(/^([0-6])-7$/, "$1-6,0").replace(/\b7\b/g, "0"))
    .join(",")
    .replace(/\b[0-6]\b/g, (d) => String(Number(d) + 1));
  const [dom, dow] =
    dayOfWeek === "*" ? [dayOfMonth, "?"] : [dayOfMonth === "*" ? "?" : dayOfMonth, weekday];
  return `cron(${minute} ${hour} ${dom} ${month} ${dow} *)`;
}

/**
 * Scopes every GitHub Actions OIDC trust condition below (S18) to this repo.
 * Spelled with GitHub's own casing, and it has to be: this string is embedded
 * in an IAM `StringLike` on `token.actions.githubusercontent.com:sub`, and
 * `StringLike` is case-sensitive with no ignore-case variant to reach for.
 *
 * Why, at length: `docs/engineering/code-notes/infra-lib-infra-stack.md`, "GITHUB_REPO_SUB".
 */
export const GITHUB_REPO_SUB = "AaronBuxbaum@5578581/diveday@1302222351";
/**
 * The reusable reg-suit publisher as `job_workflow_ref` names it when `visual.yml` calls it
 * `@main` (S18, issue #3274); `scripts/reg-suit-caller.test.mjs` holds the caller to it.
 */
export const REG_SUIT_PUBLISHER_ON_MAIN = ".github/workflows/reg-suit-publish.yml@refs/heads/main";
/** The workflow that deploys a green main (S18), as `job_workflow_ref` names it. */
export const AWS_DEPLOY_WORKFLOW_ON_MAIN = ".github/workflows/aws-deploy.yml@refs/heads/main";
/** Must match the `environment:` name .github/workflows/infra.yml's deploy job declares (S18). */
export const GITHUB_DEPLOY_ENVIRONMENT = "infra-deploy";

// IAM user names as literals, for the destination headings inside the
// credentials document. `iam.User.userName` is a token there, not a string, so
// interpolating it would print `${Token[...]}` where a name belongs.
export const SES_SENDER_USER_NAME = "diveday-ses-sender";
export const BACKUP_UPLOADER_USER_NAME = "diveday-backup-uploader";
export const MEDIA_UPLOADER_USER_NAME = "diveday-media-uploader";

/**
 * The media key prefixes CloudFront is allowed to serve.
 *
 * Why, at length: `docs/engineering/code-notes/infra-lib-infra-stack.md`, "PUBLIC_MEDIA_PREFIXES".
 */
export const PUBLIC_MEDIA_PREFIXES = [
  "arrival",
  "courses",
  "dive-sites",
  "recap",
  "shop-heroes",
  "shop-logos",
  "staff-profiles",
] as const;

/**
 * The one private prefix the app reads back (issue #1283). Named here because
 * it is both an IAM scope below and the prefix `storeMedicalClearanceDocument`
 * writes under (`src/lib/platform/storage/index.ts`); the two are a pair, and a rename
 * on one side that misses the other silently turns every retrieval into a 403.
 * Deliberately absent from {@link PUBLIC_MEDIA_PREFIXES} -- reading it back is
 * a permission-gated route, never an edge behaviour.
 */
export const MEDICAL_CLEARANCE_PREFIX = "medical-clearances";

/**
 * **Every key prefix the app writes**, and therefore the exact reach of the
 * media uploader's write grant (issue #1349).
 *
 * Why, at length: `docs/engineering/code-notes/infra-lib-infra-stack.md`, "MEDIA_WRITE_PREFIXES".
 */
export const MEDIA_WRITE_PREFIXES = [
  "arrival",
  "courses",
  "dive-sites",
  "import-receipts",
  "import-waivers",
  MEDICAL_CLEARANCE_PREFIX,
  "private-person-photos",
  "recap",
  "shop-heroes",
  "shop-logos",
  "staff-profiles",
] as const;

export const LOG_SHIPPER_USER_NAME = "diveday-cloudwatch-shipper";

/**
 * The app's own log group (S13). A literal rather than a derived token because
 * it is both an IAM policy's scope and a value a human pastes into Vercel, and
 * `${Token[...]}` is no use for the second of those.
 */
export const APP_LOG_GROUP_NAME = "/diveday/app";

/**
 * Where the full-cluster `pg_dump` lands, inside its OWN bucket since
 * 2026-08-15 (S11's `DatabaseDumpBucket`, written by S20). It shared the
 * bundles' bucket until then, and the prefix was the boundary; now the bucket
 * is the boundary and the prefix is kept for two cheap reasons: every
 * documented path (`dumps/<YYYY-MM-DD>/diveday.dump.gz`) and the watchdog's
 * date-folder listing stay exactly as they were. A trailing slash so it reads
 * as a folder in every place it is concatenated.
 */
export const DUMP_PREFIX = "dumps/";

/**
 * Where the per-shop export bundles land, and the only prefix the uploader
 * credential in S11 may write. Its counterpart to {@link DUMP_PREFIX}.
 *
 * The two no longer share a bucket, so this scoping is no longer the only thing
 * standing between a leaked Vercel environment and the dump. It stays anyway:
 * a write-only credential that ships to a third party has no business reaching
 * anything it was not built to write, and widening it *because* the dump moved
 * out is how the split stops being worth having.
 *
 * The keys themselves are built in the app, by `platformBackupObjectKey` and
 * `platformBackupCensusKey` (src/features/records/backup-export/period.ts). This
 * constant is the infrastructure half of that agreement, so
 * infra/lib/backup-freshness.test.ts asserts the two against each other rather
 * than trusting this string on its own -- a prefix that drifts from the app's
 * key builder fails as a silent weekly backup nobody notices for a week.
 */
export const EXPORT_PREFIX = "exports/";

/**
 * How long a dump is kept. Deliberately short, and deliberately not the
 * bundles' "never expire": the file holds every password hash and every medical
 * answer in the platform, and it answers a question ("Neon is gone and PITR
 * cannot reach back far enough") that is asked within days of the loss, never
 * months. Five weeks leaves room for a missed run plus a holiday and still keeps
 * the window bounded. Change this one number if H-20260730-evidence-retention-period-deletion lands somewhere else.
 *
 * It is a real 35 days only because the dump bucket is unversioned -- see the
 * bucket's own comment in S11. On a versioned bucket a lifecycle expiration
 * writes a delete marker and keeps the bytes, so this number would be half of
 * how long the file actually exists.
 */
export const DUMP_RETENTION_DAYS = 35;

/**
 * How long the account's CloudTrail log is kept (S23). A year covers the
 * question an audit log answers -- "who changed this, and when?" -- asked
 * after an incident or before a customer's security questionnaire, and keeps
 * the bucket's bytes at cents a month. Unversioned, so 365 means 365.
 */
export const AUDIT_TRAIL_RETENTION_DAYS = 365;

/**
 * The direct (non-pooled) connection string, in its own secret because the dump
 * job reads it, and the infra-deploy workflow refreshes it from Neon's
 * Management API without putting the value in CloudFormation state.
 *
 * Not folded into `diveday/env`: that secret is the stack's *outbound* hand-off
 * document, rewritten on every deploy from a rendered `.env.example`, so a value
 * pasted into it would be overwritten by the next `cdk deploy`.
 */
export const DUMP_CONNECTION_SECRET_NAME = "diveday/database-url-unpooled";

/**
 * `pg_dump` may be newer than the server but never older. The manifest keeps the
 * dump and restore drill on Postgres 17 and lets Dependabot update their digest.
 */
export const dumpImageManifest = readFileSync(
  path.join(__dirname, "../../../config/postgres-image/Dockerfile"),
  "utf8",
).trim();
export const dumpImageMatch =
  /^FROM public\.ecr\.aws\/docker\/library\/postgres:17-alpine@(sha256:[0-9a-f]{64})$/.exec(
    dumpImageManifest,
  );
if (!dumpImageMatch) throw new Error("Invalid pinned Postgres image manifest");
export const DUMP_POSTGRES_IMAGE = `public.ecr.aws/docker/library/postgres@${dumpImageMatch[1]}`;
