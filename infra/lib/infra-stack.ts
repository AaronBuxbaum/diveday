import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as ce from "aws-cdk-lib/aws-ce";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cloudtrail from "aws-cdk-lib/aws-cloudtrail";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cloudwatchActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as codebuild from "aws-cdk-lib/aws-codebuild";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as destinations from "aws-cdk-lib/aws-logs-destinations";
import * as rum from "aws-cdk-lib/aws-rum";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import * as cr from "aws-cdk-lib/custom-resources";
import type { Construct } from "constructs";
import * as esbuild from "esbuild";
import {
  type OffDotenvCredential,
  readEnvExample,
  renderCredentialsDocument,
} from "./credentials-document";
import type { ManualAction } from "./manual-actions";
import {
  alarmDescriptionFor,
  alarmNameFor,
  filterPatternFor,
  LOG_SIGNALS,
  METRIC_NAMESPACE,
  MUTATION_DURATION_SIGNAL,
  mutationDurationFilterPattern,
  queryConstructIdFor,
  RENDER_DB_QUERIES_SIGNAL,
  renderDbQueriesFilterPatternFor,
  SAVED_LOG_QUERIES,
  WEB_VITAL_SIGNALS,
  webVitalAlarmNameFor,
  webVitalFilterPatternFor,
} from "./observability";
import {
  alertEmailFrom,
  DEPLOY_REGIONS,
  EMAIL_STACK_NAME,
  GLOBAL_STACK_NAME,
  inboundMailBucketNameFrom,
  MAIN_STACK_NAME,
  PRIMARY_REGION,
  ROUTE53_METRICS_REGION,
  SES_CONFIGURATION_SET_NAME,
  SES_EVENT_TOPIC_NAME,
  SES_INBOUND_OBJECT_PREFIX,
  SES_INBOUND_TOPIC_NAME,
  SES_REGION,
  sesEmailDomainFrom,
  webhookHostFrom,
} from "./stack-config";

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
function cdkStackArnsFor(partition: string, account: string): string[] {
  return [
    `arn:${partition}:cloudformation:${PRIMARY_REGION}:${account}:stack/${MAIN_STACK_NAME}/*`,
    `arn:${partition}:cloudformation:${SES_REGION}:${account}:stack/${EMAIL_STACK_NAME}/*`,
    `arn:${partition}:cloudformation:${ROUTE53_METRICS_REGION}:${account}:stack/${GLOBAL_STACK_NAME}/*`,
  ];
}

/** The credential hand-off document. Slash-separated for the `diveday/*` secret namespace. */
// aws-cdk-lib has no Node 26 constant yet; Lambda's Node 26 runtime is a public preview.
// Swap this for the library's constant when it names one.
const NODEJS_RUNTIME = new lambda.Runtime("nodejs26.x", lambda.RuntimeFamily.NODEJS, {
  supportsInlineCode: true,
});
const CREDENTIALS_SECRET_NAME = "diveday/env";
const APP_SECRET_SEED_NAME = "diveday/app-secret-seed";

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
 * Also spelled as `owner@ownerId/repo@repoId`, not the bare `owner/repo` that
 * reads naturally -- GitHub now mints the `sub` claim's `repo:` segment that
 * way, confirmed 2026-08-12 by printing a real token's decoded claims from a
 * workflow run (`repo:AaronBuxbaum@5578581/diveday@1302222351:ref:refs/heads/
 * main`), after the trust policy, the `GitHubActionsOidcProvider`, the AWS
 * account, and AWS Organizations SCPs/RCPs were each individually ruled out
 * as the cause of "Not authorized to perform sts:AssumeRoleWithWebIdentity"
 * on every credentialed CI step touching `infra/`. A `StringLike` built from
 * the bare name (`repo:AaronBuxbaum/diveday:*`) is not a prefix of that
 * string, so it matches nothing -- the same failure shape, and the same
 * read-as-something-else risk, the casing bug once caused. Both IDs are
 * GitHub's own immutable identifiers (account id and repository id -- this
 * repo's `git remote`/API surface calls them `owner.id` and `id`), stable
 * across a rename or an ownership transfer, which is presumably why GitHub
 * started including them: a deleted-and-recreated repo of the same name
 * mints a different `sub` and stops matching a trust policy built this way,
 * closing a spoofing gap a name-only match left open.
 */
const GITHUB_REPO_SUB = "AaronBuxbaum@5578581/diveday@1302222351";
/**
 * The reusable reg-suit publisher as `job_workflow_ref` names it when `ci.yml` calls it
 * `@main` (S18, issue #3274); `scripts/reg-suit-caller.test.mjs` holds the caller to it.
 */
const REG_SUIT_PUBLISHER_ON_MAIN = ".github/workflows/reg-suit-publish.yml@refs/heads/main";
/** Must match the `environment:` name .github/workflows/infra.yml's deploy job declares (S18). */
const GITHUB_DEPLOY_ENVIRONMENT = "infra-deploy";

// IAM user names as literals, for the destination headings inside the
// credentials document. `iam.User.userName` is a token there, not a string, so
// interpolating it would print `${Token[...]}` where a name belongs.
const SES_SENDER_USER_NAME = "diveday-ses-sender";
const BACKUP_UPLOADER_USER_NAME = "diveday-backup-uploader";
const MEDIA_UPLOADER_USER_NAME = "diveday-media-uploader";

/**
 * The media key prefixes CloudFront is allowed to serve.
 *
 * Mirrors the six public `keyPrefix` values in `src/lib/platform/storage/index.ts`
 * (`storeCourseImage`, `storeRecapImage`, `storeDiveSiteImage`,
 * `storeShopLogo`, `storeShopHeroImage`, `storeArrivalImage`). The three it
 * deliberately omits -- `import-waivers`, `import-receipts` and
 * `medical-clearances` -- sit in the same bucket and hold imported medical and
 * financial records, and physicians' evaluations of named divers (issue
 * #1252). They are read server-side only and must have no route out of the
 * edge (issue #1013).
 *
 * `shop-heroes` and `arrival` were missing until issue #1352, and the way they
 * failed is the argument for the completeness test below. The upload succeeds:
 * `s3ImageStorageProvider.upload` stores the object and hands back the public
 * URL whatever the edge is configured to do, so a shop saw a save and a row was
 * written. Every viewer then got nothing -- and not even a tidy 403, because
 * the default behaviour is an origin on a reserved TLD that can never resolve,
 * so a storefront hero and a diver's arrival photo were landing in a black hole
 * built for `import-waivers/`. Nothing in the app logs says so; it is the
 * reader's failure, not the writer's.
 *
 * Adding a prefix here publishes it, so this list is checked in **both**
 * directions by `infra/lib/media-distribution.test.ts`: the private prefixes
 * must be absent, and every prefix the app writes must be either served here or
 * in that file's explicit private list -- never both, never neither. One
 * direction alone is what let two prefixes go missing while the tests stayed
 * green.
 */
const PUBLIC_MEDIA_PREFIXES = [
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
const MEDICAL_CLEARANCE_PREFIX = "medical-clearances";

/**
 * **Every key prefix the app writes**, and therefore the exact reach of the
 * media uploader's write grant (issue #1349).
 *
 * This is the wall behind `deleteS3Image`'s key check, not a restatement of it.
 * That credential holds `DeleteObject`, the only control over *which* object is
 * the key the caller names, and the grant used to be `arnForObjects("*")` -- so
 * a key that escaped its namespace was a delete anywhere in the bucket. Named
 * here, the worst case is a delete inside another prefix.
 *
 * Wider than {@link PUBLIC_MEDIA_PREFIXES} on purpose: the app *writes* the
 * import and medical namespaces, it just never serves them from the edge. The
 * two lists answer different questions and neither is derivable from the other.
 *
 * `infra/lib/media-distribution.test.ts` asserts this equals the `keyPrefix`
 * values in `src/lib/platform/storage/index.ts`, read out of that file rather than
 * restated -- because the failure mode of a short list is silent. On a missing
 * prefix `s3ImageStorageProvider.upload` sees a non-ok response and returns
 * `{ status: "failed" }` rather than throwing, so the first symptom is a shop's
 * upload not sticking, with nothing in the logs pointing at IAM.
 */
const MEDIA_WRITE_PREFIXES = [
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

const LOG_SHIPPER_USER_NAME = "diveday-cloudwatch-shipper";

/**
 * The app's own log group (S13). A literal rather than a derived token because
 * it is both an IAM policy's scope and a value a human pastes into Vercel, and
 * `${Token[...]}` is no use for the second of those.
 */
const APP_LOG_GROUP_NAME = "/diveday/app";

/**
 * Where the full-cluster `pg_dump` lands, inside its OWN bucket since
 * 2026-08-15 (S11's `DatabaseDumpBucket`, written by S20). It shared the
 * bundles' bucket until then, and the prefix was the boundary; now the bucket
 * is the boundary and the prefix is kept for two cheap reasons: every
 * documented path (`dumps/<YYYY-MM-DD>/diveday.dump.gz`) and the watchdog's
 * date-folder listing stay exactly as they were. A trailing slash so it reads
 * as a folder in every place it is concatenated.
 */
const DUMP_PREFIX = "dumps/";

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
const EXPORT_PREFIX = "exports/";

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
const DUMP_RETENTION_DAYS = 35;

/**
 * How long the account's CloudTrail log is kept (S23). A year covers the
 * question an audit log answers -- "who changed this, and when?" -- asked
 * after an incident or before a customer's security questionnaire, and keeps
 * the bucket's bytes at cents a month. Unversioned, so 365 means 365.
 */
const AUDIT_TRAIL_RETENTION_DAYS = 365;

/**
 * The direct (non-pooled) connection string, in its own secret because the dump
 * job reads it, and the infra-deploy workflow refreshes it from Neon's
 * Management API without putting the value in CloudFormation state.
 *
 * Not folded into `diveday/env`: that secret is the stack's *outbound* hand-off
 * document, rewritten on every deploy from a rendered `.env.example`, so a value
 * pasted into it would be overwritten by the next `cdk deploy`.
 */
const DUMP_CONNECTION_SECRET_NAME = "diveday/database-url-unpooled";

/**
 * `pg_dump` may be newer than the server but never older. The manifest keeps the
 * dump and restore drill on Postgres 17 and lets Dependabot update their digest.
 */
const dumpImageManifest = readFileSync(
  path.join(__dirname, "../../config/postgres-image/Dockerfile"),
  "utf8",
).trim();
const dumpImageMatch =
  /^FROM public\.ecr\.aws\/docker\/library\/postgres:17-alpine@(sha256:[0-9a-f]{64})$/.exec(
    dumpImageManifest,
  );
if (!dumpImageMatch) throw new Error("Invalid pinned Postgres image manifest");
const DUMP_POSTGRES_IMAGE = `public.ecr.aws/docker/library/postgres@${dumpImageMatch[1]}`;

export class InfraStack extends cdk.Stack {
  /**
   * Every step a human still has to perform, in one uniform shape.
   * `infra/lib/manual-actions.test.ts` renders this to
   * docs/engineering/manual-actions.md and asserts the committed file matches.
   */
  readonly manualActions: readonly ManualAction[];

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const bucketName = this.node.tryGetContext("bucketName") || "diveday-vrt";
    const userName = this.node.tryGetContext("userName") || "reg-suit-bot";

    // Every access key this stack mints is created by CloudFormation and its
    // value delivered through the credential hand-off secret (S16). Rotation is a
    // deploy, not a console visit: `AWS::IAM::AccessKey.Serial` may only ever be
    // incremented, and incrementing it makes CloudFormation replace the key --
    // create-then-delete, so the user is transiently at IAM's two-key ceiling
    // and never below one working key.
    //
    //   pnpm infra:deploy DiveDay --parameters CredentialSerial=2
    //
    // Naming the stack is not decoration: `--parameters` with no `STACK:`
    // qualifier is applied to every stack in the deploy, and the email stack
    // (S8) declares no parameters at all -- so an unqualified rotation would
    // rotate these keys and then fail on `Parameters: [CredentialSerial] do not
    // exist in the template`, leaving the operator to work out whether the
    // rotation happened. scripts/infra-deploy.mjs refuses that shape outright.
    //
    // **A CloudFormation parameter, not a `--context` value, and that is the
    // whole point.** Context is per-invocation: with `--context`, the deploy
    // *after* a rotation -- any unrelated deploy, run without the flag -- would
    // synthesize `Serial: 1` again, replace all eight keys, and silently delete
    // the freshly-placed ones. Email and SMS would start failing on
    // `InvalidClientTokenId` with nothing connecting it to the deploy. A stack
    // parameter is remembered by CloudFormation instead, and `cdk deploy`
    // defaults `--previous-parameters` to true, so omitting the flag keeps the
    // deployed value. Forgetting it is a no-op, which is the only safe way for
    // a footgun this destructive to behave.
    //
    // One serial for all eight rather than one each: the credentials leave in a
    // single document and land in the same four places, so a partial rotation
    // saves almost nothing, and eight template parameters would be eight more
    // things to keep straight for that almost-nothing.
    const credentialSerial = new cdk.CfnParameter(this, "CredentialSerial", {
      type: "Number",
      default: 1,
      minValue: 1,
      description:
        "Increment to rotate every access key this stack mints, then re-place the new values (see docs/engineering/manual-actions.md). Deploys that omit it keep the deployed value.",
    });

    /**
     * The value halves of one identity's credential, as CloudFormation tokens.
     *
     * `constructId` is passed rather than derived because `RegSuitUserAccessKey`
     * predates this helper, and changing its logical id would replace the key on
     * a *different* schedule than the serial does.
     */
    const mintedKeys: iam.CfnAccessKey[] = [];
    const keyedUsers: iam.User[] = [];
    const mintAccessKey = (constructId: string, user: iam.User) => {
      const accessKey = new iam.CfnAccessKey(this, constructId, {
        userName: user.userName,
        serial: credentialSerial.valueAsNumber,
      });
      mintedKeys.push(accessKey);
      keyedUsers.push(user);
      return { id: accessKey.ref, secret: accessKey.attrSecretAccessKey };
    };

    /** `.env.example` keys this stack fills in, accumulated as each identity is created. */
    const envValues: Record<string, string> = {};
    /** Credentials whose destination is not a dotenv file. */
    const offDotenvCredentials: OffDotenvCredential[] = [];

    // 1. Create S3 Bucket for Visual Regression
    const bucket = new s3.Bucket(this, "VisualRegressionBucket", {
      bucketName: bucketName,
      publicReadAccess: true,
      blockPublicAccess: new s3.BlockPublicAccess({
        blockPublicAcls: false,
        blockPublicPolicy: false,
        ignorePublicAcls: false,
        restrictPublicBuckets: false,
      }),
      cors: [
        {
          allowedHeaders: ["*"],
          allowedMethods: [s3.HttpMethods.GET],
          allowedOrigins: ["*"],
        },
      ],
      websiteIndexDocument: "index.html",
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      lifecycleRules: [
        // The pruner (section 15) is what bounds this bucket, and it is the
        // only bound that understands what a baseline is: it keeps the tips of
        // `main`'s own first-parent chain -- at least ten of them by *count*,
        // and every one published in the last 72 hours -- plus everything of
        // any kind under a day old, precisely so neither a quiet month nor a
        // fast week leaves an open branch with nothing to compare against. An
        // S3 expiry counts only days, so at 30 it
        // deleted the very snapshots the pruner had preserved -- and a run with
        // no baseline reports `Changed: 0`, which reads exactly like nothing
        // broke. The pruner is authoritative; this rule may only ever be a
        // floor beneath it.
        //
        // 60 days, lowered from 180 on 2026-09-10 (issue #1651). What this rule
        // bounds is not steady state -- the pruner reclaims a branch snapshot
        // within about thirty hours, so in normal running nothing here is ever
        // sixty days old. What it bounds is the *pruner-stopped* failure: at
        // roughly 91 CI runs a day and ~213 MB a run (854 PNGs at ~250 KB), a
        // dead pruner accumulates about 19 GB a day, so the ceiling on a silent
        // outage falls from ~3.5 TB (~$80/month) to ~1.15 TB (~$27/month). 60
        // is still sixty chances for the pruner to act first and still far
        // outside any open branch's life, which is the only thing the floor may
        // never reach inside of.
        {
          id: "expire-old-visual-snapshots",
          enabled: true,
          // `-c visualSnapshotExpiryDays=N` changes it without editing code.
          expiration: cdk.Duration.days(
            Number(this.node.tryGetContext("visualSnapshotExpiryDays") ?? 60),
          ),
        },
        {
          id: "abort-incomplete-multipart-uploads",
          enabled: true,
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
    });

    // 2. Create IAM User for reg-suit
    const user = new iam.User(this, "RegSuitUser", {
      userName: userName,
    });

    // 3. Grant Permissions
    bucket.grantReadWrite(user);
    user.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:PutObjectAcl", "s3:GetObjectAcl"],
        resources: [bucket.arnForObjects("*")],
      }),
    );

    // 4. Create Access Key for reg-suit.
    //
    // This one used to publish its secret as an unmasked `IAMUserSecretKey`
    // stack output. `cloudformation:DescribeStacks` returns resolved outputs, so
    // that credential was readable by the cdk-deployer user (S5, which holds
    // DescribeStacks on every stack in the account) and by both "read-only" MCP
    // users (S6, whose ReadOnlyAccess includes it) -- each of which then had
    // s3:DeleteObject* on an unversioned bucket via `grantReadWrite` below.
    // Three identities' stated security rationale defeated by one output.
    //
    // The secret now goes to Secrets Manager (S16) and nowhere else. Outputs
    // carry names, ARNs, and instructions; never key material.
    const regSuitKey = mintAccessKey("RegSuitUserAccessKey", user);
    // The bucket's own region, not a literal anywhere else. reg-suit's S3
    // client and scripts/prune-visual-bucket.mjs both need it, and both were
    // pinned to us-east-1 while the bucket moved with the estate -- a wrong
    // region reads as "no baseline for this commit", not as an error.
    envValues.REG_SUIT_AWS_REGION = this.region;
    envValues.REG_SUIT_S3_BUCKET_NAME = bucket.bucketName;
    envValues.REG_SUIT_AWS_ACCESS_KEY_ID = regSuitKey.id;
    envValues.REG_SUIT_AWS_SECRET_ACCESS_KEY = regSuitKey.secret;

    // 5. Create a dedicated CDK Deployer user for managing all future infrastructure.
    //
    // This user holds no direct AWS permissions of its own. `cdk bootstrap`
    // provisions deploy-role/file-publishing-role/image-publishing-role/lookup-role
    // in this account; the deployer just needs to assume them.
    //
    // Be careful how much comfort to take from that. It is a real improvement
    // over handing out AdministratorAccess directly -- the credential is useless
    // outside CloudFormation, and revoking it is one `DeleteAccessKey`. But it
    // is *not* a privilege boundary: the deploy role passes a CloudFormation
    // execution role, and a plain `cdk bootstrap` leaves that role at
    // AdministratorAccess (`--cloudformation-execution-policies` defaults to
    // empty). Anything deployable is therefore reachable from this key,
    // including a stack that reads S16's credentials secret. Bootstrapping with
    // scoped execution policies is what would actually bound it, and it is a
    // manual action (S17, `cdk-bootstrap`). Until then, treat this key as an
    // administrator credential -- which is why the document in S16 marks it
    // workstation-only.
    const deployerUser = new iam.User(this, "CdkDeployerUser", {
      userName: "cdk-deployer",
    });

    // Read the qualifier the exact same way the stack's own synthesizer
    // resolves it, so this can never drift from what `cdk bootstrap` /
    // `cdk deploy` actually use - no hardcoded "hnb659fds" to fall out of
    // sync if someone later sets the context override or bootstraps with
    // `--qualifier`.
    const bootstrapQualifier: string =
      this.node.tryGetContext("@aws-cdk/core:bootstrapQualifier") ??
      cdk.DefaultStackSynthesizer.DEFAULT_QUALIFIER;
    //
    // Every region a stack deploys into, not just this one, because a bootstrap
    // role's name ends in the region it was bootstrapped into. An identity
    // holding only this region's four cannot deploy the uptime stack at all,
    // and the failure is `sts:AssumeRole` on
    // `cdk-<qualifier>-deploy-role-<account>-us-east-1`, which reads as a bad
    // trust policy rather than as a missing grant. Read off the registry the
    // stacks pin themselves to (config/aws-regions.mjs) and already deduped
    // there, so the day everything shares one region this list is one entry
    // rather than the same entry three times.
    const deploymentRegions = DEPLOY_REGIONS;
    const bootstrapRoleArns = (roleName: string) =>
      deploymentRegions.map(
        (region) =>
          `arn:${this.partition}:iam::${this.account}:role/cdk-${bootstrapQualifier}-${roleName}-${this.account}-${region}`,
      );
    const bootstrapVersionParameterArns = deploymentRegions.map(
      (region) =>
        `arn:${this.partition}:ssm:${region}:${this.account}:parameter/cdk-bootstrap/${bootstrapQualifier}/version`,
    );

    deployerUser.addToPolicy(
      new iam.PolicyStatement({
        sid: "AssumeCdkBootstrapRoles",
        actions: ["sts:AssumeRole"],
        resources: [
          ...bootstrapRoleArns("deploy-role"),
          ...bootstrapRoleArns("file-publishing-role"),
          ...bootstrapRoleArns("image-publishing-role"),
          ...bootstrapRoleArns("lookup-role"),
        ],
      }),
    );

    // The three stacks by name, not `stack/*/*` in each region. `cdk deploy`
    // only ever describes the stack it is deploying, so the wildcard bought
    // nothing and cost the difference between "this app's stacks" and "every
    // CloudFormation stack in the account" -- whose outputs nobody here audits,
    // and S4 above is the record of what a stack output can turn out to hold.
    // This key is workstation-distributed, and the same three names the two CI
    // roles are scoped to (S18), from the one helper.
    deployerUser.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadStackStatusAndBootstrapVersion",
        actions: ["cloudformation:DescribeStacks", "ssm:GetParameter"],
        resources: [
          ...cdkStackArnsFor(this.partition, this.account),
          ...bootstrapVersionParameterArns,
        ],
      }),
    );

    // Outputs for reg-suit
    new cdk.CfnOutput(this, "S3BucketName", {
      value: bucket.bucketName,
      description: "The name of the created S3 bucket",
    });

    new cdk.CfnOutput(this, "S3WebsiteURL", {
      value: bucket.bucketWebsiteUrl,
      description: "The website endpoint for the visual regression reports",
    });

    const deployerKey = mintAccessKey("CdkDeployerUserAccessKey", deployerUser);
    offDotenvCredentials.push({
      destination: "diveday-deployer -> ~/.aws/credentials",
      note: "The workstation-only CDK deployer profile. The post-deploy wizard writes it automatically; never copy it into a dotenv file, Vercel, or GitHub.",
      body: [
        "[diveday-deployer]",
        `aws_access_key_id = ${deployerKey.id}`,
        `aws_secret_access_key = ${deployerKey.secret}`,
        `region = ${this.region}`,
      ],
    });

    // 6. (retired 2026-09-02) `diveday-mcp-readonly-local` and
    // `diveday-mcp-readonly-cloud` lived here: two IAM users holding
    // ReadOnlyAccess and a live access key each, provisioned for an AWS API MCP
    // server that was never wired up. `.mcp.json` lists Sentry, next-devtools,
    // vercel, playwright and context7, and no `aws` entry, so both were
    // credentials shipped to a workstation and a cloud sandbox for nothing --
    // and two more identities on every rotation and verification list, which is
    // the real cost: a key nobody uses is a key nobody notices leaking.
    //
    // Standing them back up is a stack edit, not a lost artifact. If an AWS MCP
    // server ever arrives, mint the identity then, with the Deny on
    // `secretsmanager:GetSecretValue` this pair carried -- ReadOnlyAccess is
    // AWS's policy to change, not ours, and it already grants
    // `cloudformation:DescribeStacks`.

    // 7. Cost guardrails - alert-only, never auto-disable anything.
    // See ADR 20260802-aws-cost-guardrails for why these two mechanisms and
    // these thresholds specifically.
    // The operational mailbox, not a personal inbox: every other alert path in
    // the product already terminated here (`ALERT_EMAIL` in
    // src/lib/platform/platform-mail.ts, Sentry issue alerts, the cron monitor's missed
    // check-in), and the AWS cost alerts were the one that still landed
    // somewhere else. Kept as a context override so a fork or a second account
    // can point it elsewhere without editing the stack (OPS-4).
    const alertEmail = alertEmailFrom(this);
    // Raised from 30 to 90 on 2026-09-10 (second amendment to ADR
    // 20260802-aws-cost-guardrails), in the same change that turned the
    // thresholds below from percentages into dollars. Both moves come from one
    // fact: this account then carried a Business Support+ subscription at about
    // $25/month (dropped to Basic on 2026-11-02; the floor is now $18.55 and the
    // first notification is $30 -- ADR amendment 2026-11-05), and a fixed floor that size cannot be made small relative to
    // any cap a pre-pilot app would be willing to set. The floor, read off the
    // August and early-September bills rather than estimated --
    //
    //   Business Support+                                  25.00
    //   S3, four buckets, visual regression the bulk of it  12.00
    //   Route 53 health check (30s, string match)            2.75
    //   CloudWatch metrics and alarms past the free ten      2.50
    //   Secrets Manager, three secrets                       1.20
    //   Tax                                                  0.10
    //                                                      ------
    //                                                       43.55
    //
    // -- is 145% of the old $30 cap, so every one of the five notifications
    // would have fired on the first day of every month forever, on cost that
    // never changes. 90 leaves roughly twice the floor in headroom for the
    // things that are about to start costing money (the media distribution now
    // that the account is verified, SES and SNS once shops send, RUM), which is
    // what the cap is for. The S3 line is the one to be suspicious of rather
    // than to budget around: nothing has attributed it to a bucket, and issue
    // #1651 is where that gets done.
    const monthlyBudgetLimit = Number(this.node.tryGetContext("monthlyBudgetLimit") ?? 90);

    const emailSubscriber = (address: string): budgets.CfnBudget.SubscriberProperty => ({
      subscriptionType: "EMAIL",
      address,
    });

    // **Dollars, not percentages.** `thresholdType` read `PERCENTAGE` until
    // 2026-09-10, and a percentage threshold is a statement about the cap where
    // the thing anyone wants to be told about is the bill. While the fixed
    // floor was $1.40 the two were interchangeable and the percentage read more
    // naturally; at $43.55 they are not, because 50% of any cap low enough to
    // be an early warning is *below* the cost of doing nothing. The deeper
    // problem is that a percentage silently re-prices every threshold whenever
    // fixed cost is added -- which is exactly what a support subscription did
    // here, with nothing in the stack changing. An absolute figure is chosen
    // against the floor, says what it means in the notification email, and
    // stays put when the cap moves.
    const budgetNotification = (
      notificationType: "ACTUAL" | "FORECASTED",
      thresholdUsd: number,
    ): budgets.CfnBudget.NotificationWithSubscribersProperty => ({
      notification: {
        notificationType,
        comparisonOperator: "GREATER_THAN",
        threshold: thresholdUsd,
        thresholdType: "ABSOLUTE_VALUE",
      },
      subscribers: [emailSubscriber(alertEmail)],
    });

    // No `budgetName` here, deliberately: a fixed one collides with itself on
    // the replacement `--context monthlyBudgetLimit=...` forces. See the
    // "Troubleshooting" note in docs/engineering/infrastructure-runbook.md
    // S6 for the mechanism; the resolved name is in the output below.
    const monthlyCostGuardrail = new budgets.CfnBudget(this, "MonthlyCostGuardrail", {
      budget: {
        budgetType: "COST",
        timeUnit: "MONTHLY",
        budgetLimit: {
          amount: monthlyBudgetLimit,
          unit: "USD",
        },
      },
      notificationsWithSubscribers: [
        // About $11 above the $18.55 floor: the first month in which something is
        // running that was not running before. This is the notification the
        // whole guardrail exists for, and the one the old 50% had stopped
        // being able to be.
        budgetNotification("ACTUAL", 30),
        budgetNotification("ACTUAL", 70),
        // Trending to exceed the cap before the month is over.
        budgetNotification("FORECASTED", monthlyBudgetLimit),
        budgetNotification("ACTUAL", monthlyBudgetLimit),
        // Outside-normal-bands siren: still just an email, nothing stops running.
        budgetNotification("ACTUAL", monthlyBudgetLimit * 2),
      ],
    });

    new cdk.CfnOutput(this, "MonthlyCostGuardrailBudgetName", {
      value: monthlyCostGuardrail.ref,
      description:
        "AWS-assigned name of the monthly cost guardrail budget (Billing and Cost Management -> Budgets). No longer a fixed literal -- see the comment above.",
    });

    // AWS-managed Cost Anomaly Detection catches an unexpectedly fast rate of
    // increase in any one service - the thing the fixed budget thresholds
    // above can't see while spend is still comfortably under the cap.
    const anomalyMonitor = new ce.CfnAnomalyMonitor(this, "ServiceCostAnomalyMonitor", {
      monitorName: "diveday-service-cost-anomalies",
      monitorType: "DIMENSIONAL",
      monitorDimension: "SERVICE",
    });

    new ce.CfnAnomalySubscription(this, "ServiceCostAnomalySubscription", {
      subscriptionName: "diveday-service-cost-anomaly-alerts",
      frequency: "DAILY",
      monitorArnList: [anomalyMonitor.attrMonitorArn],
      subscribers: [{ type: "EMAIL", address: alertEmail }],
      thresholdExpression: JSON.stringify({
        Dimensions: {
          Key: "ANOMALY_TOTAL_IMPACT_ABSOLUTE",
          MatchOptions: ["GREATER_THAN_OR_EQUAL"],
          Values: ["1"],
        },
      }),
    });

    new cdk.CfnOutput(this, "CostAlertEmail", {
      value: alertEmail,
      description:
        "Where budget threshold and cost-anomaly alerts are sent. Override with --context alertEmail=...",
    });

    // The app's own origin, used to subscribe its webhook routes to the two SNS
    // topics below (SES delivery events in S8, SMS delivery receipts in S10).
    // Both were runbook steps until ADR 20260803-webhook-subscriptions-in-cdk;
    // an unsubscribed topic is the failure nothing detects, because every hop
    // either side of it looks perfectly healthy while no event ever arrives.
    //
    // Defaulted rather than gated behind an opt-in flag, deliberately. A
    // conditional subscription is worse than no automation: once created by a
    // flagged deploy, the next *unflagged* `cdk deploy` drops the resource from
    // the template and CloudFormation deletes it - restoring the exact silent
    // gap this exists to close, at the moment someone least expects it.
    //
    // Must be the canonical origin. `dive.day` 308-redirects to `www.dive.day`,
    // and a redirect is not a confirmation.
    const webhookHost = webhookHostFrom(this);
    const webhookSubscription = (path: string) =>
      new subscriptions.UrlSubscription(`${webhookHost}${path}`);

    // 8. The app's SES credential. Everything else about SES -- the verified
    // identity, the configuration set and its event destination, the SNS topic
    // the events arrive on, and the two reputation alarms -- moved to its own
    // stack in its own region on 2026-09-03 (infra/lib/email-stack.ts, ADR
    // 20260910-one-region-in-us-east-2). The SES sandbox is per region and
    // CloudFormation is regional, so mail that can move on its own means a
    // second stack -- and it has, to SES_REGION (ADR 20260924-one-region-in-us-east-1).
    //
    // The sender stays here, and it is not an oversight: IAM is global, its
    // access key belongs in the one credentials document this stack renders
    // (S16), and keeping it out of the email stack is what lets the two share
    // no synth-time reference at all. The policy below is therefore written
    // against ARNs built from `stack-config.ts`'s constants rather than from
    // the constructs that create them -- the one place a name typed twice
    // would matter, which is why neither name is typed twice.
    //
    // A deploy of this stack alone drops the old region's identity, topic and
    // alarms; a deploy of both moves the mail. They can go in either order:
    // sends fail with `MessageRejected` in the window where the credential
    // names a region whose identity does not exist yet, and recover with no
    // intervention once it does.
    const sesEmailDomain = sesEmailDomainFrom(this);

    const sesSenderUser = new iam.User(this, "SesSenderUser", {
      userName: SES_SENDER_USER_NAME,
    });

    // A send is authorized against **every** SES resource it touches, and the
    // configuration set is attached to the identity -- so it is on every send,
    // whether or not the app names it. `EmailIdentity.grantSendEmail`, which
    // this replaced when the identity moved, only ever adds the identity ARN,
    // which leaves the config set unauthorized and every send answering 403
    // `AccessDeniedException` on `configuration-set/diveday-transactional-email`
    // -- including sends to the mailbox simulator, which is how this was found.
    // Both ARNs, or neither works.
    sesSenderUser.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["ses:SendEmail", "ses:SendRawEmail"],
        resources: [
          this.formatArn({
            service: "ses",
            region: SES_REGION,
            resource: "identity",
            resourceName: sesEmailDomain,
          }),
          this.formatArn({
            service: "ses",
            region: SES_REGION,
            resource: "configuration-set",
            resourceName: SES_CONFIGURATION_SET_NAME,
          }),
        ],
      }),
    );

    const sesSenderKey = mintAccessKey("SesSenderUserAccessKey", sesSenderUser);
    // Named, not `this.region`, for the same reason PLACES_AWS_REGION is (S12):
    // the region an AWS credential calls is a decision when the service is set
    // up in exactly one of them. The SDK builds `email.<region>.amazonaws.com`
    // out of this string, and the identity exists in one region only.
    envValues.SES_AWS_REGION = SES_REGION;
    envValues.SES_AWS_ACCESS_KEY_ID = sesSenderKey.id;
    envValues.SES_AWS_SECRET_ACCESS_KEY = sesSenderKey.secret;

    // 8b. Mail divers send back (ADR 20260907-two-way-inbox) is the email
    // stack's, not this one's: SES receives only for an identity verified in
    // the **receiving** region, so the rule set has to sit beside the identity
    // (ADR 20260910-one-region-in-us-east-2). What stays here is the half that is
    // global or belongs in the credentials document.
    //
    // The sender reads what SES received: one user, one more grant, no fourth
    // credential to rotate. Read only, this bucket only. Scoped by an ARN built
    // from the name rather than by `grantRead` on the construct -- the bucket
    // is in another stack, and an S3 ARN carries no region, so the two
    // constants are the whole joint.
    const inboundMailBucketArn = this.formatArn({
      service: "s3",
      region: "",
      account: "",
      resource: inboundMailBucketNameFrom(this),
    });
    // `/mail/*`, not `/*`: the receipt rule writes under one prefix
    // (objectKeyPrefix in the email stack), and this credential is the one
    // shipped to Vercel as SES_AWS_ACCESS_KEY_ID. Scoping to the prefix costs
    // nothing and means a leaked app credential cannot read whatever a future
    // writer puts elsewhere in a bucket full of divers' own words.
    sesSenderUser.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [`${inboundMailBucketArn}/${SES_INBOUND_OBJECT_PREFIX}*`],
      }),
    );
    sesSenderUser.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ["s3:ListBucket", "s3:GetBucketLocation"],
        resources: [inboundMailBucketArn],
      }),
    );
    envValues.EMAIL_INBOUND_SNS_TOPIC_ARN = this.formatArn({
      service: "sns",
      region: SES_REGION,
      resource: SES_INBOUND_TOPIC_NAME,
    });
    envValues.EMAIL_INBOUND_S3_BUCKET = inboundMailBucketNameFrom(this);

    // 9. SNS direct-to-phone SMS sending - see ADR 20260802-sns-sms-adapter.
    // This is a distinct SNS use from the email stack's SesEmailEventNotifications
    // (that topic carries *inbound* SES event notifications the app subscribes
    // to; this IAM user only ever calls sns:Publish outbound, no topic involved).
    // A least-privilege IAM user, scoped to publishing only - never full SNS
    // access, and never able to create/manage topics or subscriptions.
    const snsSmsSenderUser = new iam.User(this, "SnsSmsSenderUser", {
      userName: "diveday-sns-sms-sender",
    });
    snsSmsSenderUser.addToPolicy(
      new iam.PolicyStatement({
        actions: ["sns:Publish"],
        // A direct-to-phone-number Publish (no TopicArn) has no ARN to scope
        // to - AWS requires "*" for this call shape. The action list is the
        // actual boundary: this user can publish and nothing else (no
        // topic/subscription management, no read access to any topic).
        resources: ["*"],
      }),
    );

    const snsSmsSenderKey = mintAccessKey("SnsSmsSenderUserAccessKey", snsSmsSenderUser);
    envValues.SNS_AWS_REGION = this.region;
    envValues.SNS_AWS_ACCESS_KEY_ID = snsSmsSenderKey.id;
    envValues.SNS_AWS_SECRET_ACCESS_KEY = snsSmsSenderKey.secret;

    // 10. SMS delivery receipts - see ADR 20260802-sms-delivery-receipts.
    //
    // The awkward part, and the reason this is a pipeline rather than a topic
    // subscription: **SNS has no delivery webhook for a direct-to-phone
    // `Publish`.** Email gets one from SES, WhatsApp gets one from Meta, but an
    // SMS receipt is written to CloudWatch Logs and nowhere else. A CloudWatch
    // subscription filter can only target Lambda, Kinesis, or Firehose - not
    // SNS - so reaching the app takes a forwarder.
    //
    // Logs -> filter -> Lambda -> SNS topic -> /api/webhooks/sms. The extra SNS hop
    // buys the thing that makes it worth having: the receipt arrives over the
    // same signed SNS envelope the SES webhook already verifies, so the app
    // needs no new authentication path for a third provider.
    const smsDeliveryReceipts = new sns.Topic(this, "SmsDeliveryReceipts", {
      topicName: "diveday-sms-delivery-receipts",
    });

    smsDeliveryReceipts.addSubscription(webhookSubscription("/api/webhooks/sms"));

    // Replies to DiveDay's texting number ride the same topic (ADR
    // 20261007-sms-stop-and-help). AWS End User Messaging answers HELP and STOP
    // itself from the keyword replies set on the number, and forwards every
    // inbound text here so /api/webhooks/sms can keep the app's own stop list.
    // The number is requested and registered by hand (manual action
    // sns-sms-account-limits), so this stack supplies only the role the number's
    // two-way setting names.
    const smsTwoWayRole = new iam.Role(this, "SmsTwoWayRole", {
      roleName: "diveday-sms-two-way",
      assumedBy: new iam.ServicePrincipal("sms-voice.amazonaws.com").withConditions({
        StringEquals: { "aws:SourceAccount": this.account },
        ArnLike: {
          "aws:SourceArn": `arn:${this.partition}:sms-voice:${this.region}:${this.account}:phone-number/*`,
        },
      }),
      description: "Lets AWS End User Messaging forward texts sent to DiveDay's number.",
    });
    smsDeliveryReceipts.grantPublish(smsTwoWayRole);

    // SNS assumes this to write delivery receipts.
    const smsDeliveryStatusRole = new iam.Role(this, "SnsSmsDeliveryStatusRole", {
      roleName: "diveday-sns-sms-delivery-status",
      assumedBy: new iam.ServicePrincipal("sns.amazonaws.com"),
      description: "Lets SNS write SMS delivery receipts to CloudWatch Logs.",
    });
    smsDeliveryStatusRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents",
          "logs:PutMetricFilter",
          "logs:PutRetentionPolicy",
        ],
        resources: ["*"],
      }),
    );

    // SNS writes to these exact names, and creates them itself on first send if
    // they are absent. They are declared here so retention is bounded rather
    // than "never expire" - these records name a diver's phone number, so
    // keeping them forever is a liability, and the app has already copied the
    // outcome it needs onto the delivery row.
    const smsLogGroupPrefix = `sns/${this.region}/${this.account}/DirectPublishToPhoneNumber`;
    const smsSuccessLogs = new logs.LogGroup(this, "SnsSmsDeliveryLogs", {
      logGroupName: smsLogGroupPrefix,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const smsFailureLogs = new logs.LogGroup(this, "SnsSmsDeliveryFailureLogs", {
      logGroupName: `${smsLogGroupPrefix}/Failure`,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Republishes each receipt verbatim so the app parses the same bytes
    // CloudWatch wrote. Inline rather than a bundled asset: it is a dozen lines
    // with no dependencies beyond the SDK the runtime already ships, and a
    // build step for that would be more moving parts than the function.
    // Explicit, because a Lambda that creates its own log group creates it with
    // no retention and it grows forever. Every other group in the account is
    // bounded; these were the three that were not.
    //
    // Not `/aws/lambda/diveday-sms-receipt-forwarder`. That is the name Lambda
    // gives the group it creates on a function's first invocation, and this
    // function had already run before the stack declared a group for it -- so
    // the first deploy carrying this resource failed change-set validation
    // with "already exists" (2026-09-02). A name Lambda would never pick
    // cannot collide with one it already made, and `logGroup` on the function
    // below points its logging config here regardless of the name. The
    // auto-created group is orphaned rather than adopted: delete it once
    // (docs/engineering/sms-delivery-receipts-runbook.md), and nothing
    // writes to it again.
    const smsReceiptForwarderLogs = new logs.LogGroup(this, "SmsReceiptForwarderLogs", {
      logGroupName: "/diveday/lambda/sms-receipt-forwarder",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const smsReceiptForwarder = new lambda.Function(this, "SmsReceiptForwarder", {
      functionName: "diveday-sms-receipt-forwarder",
      runtime: NODEJS_RUNTIME,
      handler: "index.handler",
      timeout: cdk.Duration.seconds(30),
      logGroup: smsReceiptForwarderLogs,
      environment: { TOPIC_ARN: smsDeliveryReceipts.topicArn },
      code: lambda.Code.fromInline(`
const { gunzipSync } = require("node:zlib");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const sns = new SNSClient({});

exports.handler = async (event) => {
  const payload = JSON.parse(gunzipSync(Buffer.from(event.awslogs.data, "base64")).toString("utf8"));
  // CONTROL_MESSAGE is CloudWatch checking the destination is reachable.
  if (payload.messageType !== "DATA_MESSAGE") return;
  for (const logEvent of payload.logEvents ?? []) {
    await sns.send(new PublishCommand({ TopicArn: process.env.TOPIC_ARN, Message: logEvent.message }));
  }
};
`),
    });
    smsDeliveryReceipts.grantPublish(smsReceiptForwarder);

    for (const [id, group] of [
      ["SnsSmsDeliveryLogsToTopic", smsSuccessLogs],
      ["SnsSmsDeliveryFailureLogsToTopic", smsFailureLogs],
    ] as const) {
      new logs.SubscriptionFilter(this, id, {
        logGroup: group,
        destination: new destinations.LambdaDestination(smsReceiptForwarder),
        // Every record, unfiltered: the app decides what it models, and a
        // filter pattern here would silently drop receipt shapes AWS adds later.
        filterPattern: logs.FilterPattern.allEvents(),
      });
    }

    new cdk.CfnOutput(this, "SmsDeliveryReceiptsTopicArn", {
      value: smsDeliveryReceipts.topicArn,
      description: `SNS topic carrying SMS delivery receipts and replies to the texting number. ${webhookHost}/api/webhooks/sms is subscribed by this stack; set this ARN as SMS_SNS_TOPIC_ARN in the app.`,
    });

    new cdk.CfnOutput(this, "SmsTwoWayRoleArn", {
      value: smsTwoWayRole.roleArn,
      description:
        "The role the texting number's two-way setting names, alongside SmsDeliveryReceiptsTopicArn (manual action sns-sms-account-limits).",
    });

    // Switch delivery-status logging on. There is no native resource for this:
    // `AWS::SNS::Topic.DeliveryStatusLogging` covers only the http/sqs/lambda/
    // firehose/application protocols and is scoped to a topic, whereas a
    // direct-to-phone `Publish` uses no topic and is configured by the
    // account-level `SetSMSAttributes` API.
    //
    // No native resource is not the same as not expressible, though, and this
    // is exactly what `AwsCustomResource` is for. Leaving it as a runbook step
    // would make the one thing nothing else can detect - every downstream hop
    // sits idle and healthy-looking without it - also the one thing a human has
    // to remember. `SetSMSAttributes` merges the attributes it is given rather
    // than replacing the set, so this touches neither the spend limit nor the
    // default SMS type.
    const smsDeliveryStatusAttributes = new cr.AwsCustomResource(
      this,
      "SnsSmsDeliveryStatusAttributes",
      {
        // Deploy-time output nobody reads, in a group that would otherwise
        // never expire. A month is more than enough to diagnose a deploy.
        logGroup: new logs.LogGroup(this, "SnsSmsDeliveryStatusAttributesLogs", {
          logGroupName: "/aws/lambda/diveday-sns-sms-delivery-status-attributes",
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        onCreate: {
          service: "SNS",
          action: "setSMSAttributes",
          parameters: {
            attributes: {
              DeliveryStatusIAMRole: smsDeliveryStatusRole.roleArn,
              // Every send is logged. Set to "0" to record only failures, which
              // is the cheaper posture if volume ever makes the CloudWatch line
              // per message worth counting.
              DeliveryStatusSuccessSamplingRate: "100",
            },
          },
          physicalResourceId: cr.PhysicalResourceId.of("sns-sms-delivery-status"),
        },
        // Same call on update, so changing the role or the sampling rate is a
        // stack deploy rather than a second thing to remember.
        onUpdate: {
          service: "SNS",
          action: "setSMSAttributes",
          parameters: {
            attributes: {
              DeliveryStatusIAMRole: smsDeliveryStatusRole.roleArn,
              DeliveryStatusSuccessSamplingRate: "100",
            },
          },
          physicalResourceId: cr.PhysicalResourceId.of("sns-sms-delivery-status"),
        },
        // Cleared on delete: the role goes with the stack, and an account left
        // pointing at a deleted role logs nothing while looking configured.
        onDelete: {
          service: "SNS",
          action: "setSMSAttributes",
          parameters: { attributes: { DeliveryStatusIAMRole: "" } },
        },
        policy: cr.AwsCustomResourcePolicy.fromStatements([
          // SetSMSAttributes takes no resource ARN - it is account-level state.
          new iam.PolicyStatement({ actions: ["sns:SetSMSAttributes"], resources: ["*"] }),
          // Handing SNS a role to assume is a PassRole, scoped to that one role.
          new iam.PolicyStatement({
            actions: ["iam:PassRole"],
            resources: [smsDeliveryStatusRole.roleArn],
          }),
        ]),
        installLatestAwsSdk: false,
      },
    );
    // The attributes name the role, so it has to exist first.
    smsDeliveryStatusAttributes.node.addDependency(smsDeliveryStatusRole);

    // The account's SMS spend limit and country rules, set by the stack rather
    // than by hand. See sms-account-guard-handler.ts for why this is a Lambda
    // and not `AWS::SMSVOICE::ProtectConfiguration`.
    //
    // **The spend limit can only go as high as the AWS Support case granted**
    // ($50 a month in us-east-1, October 2026). Raise the quota first, then this
    // number; setting it higher fails the deploy with a plain AWS error.
    //
    // Texts go to the United States only: the toll-free number cannot send
    // anywhere else (ADR 20261007-sms-stop-and-help), and a country DiveDay does
    // not serve is a sending loop or a stolen key running up international rates.
    // To serve another country, add its code here after reading that country's
    // carrier rules. The configuration is the account default, which is the one
    // that also governs SNS.
    const bundleLambdaHandler = (entryPath: string): string => {
      const result = esbuild.buildSync({
        entryPoints: [entryPath],
        write: false,
        bundle: true,
        target: "node26",
        format: "cjs",
        platform: "node",
        external: ["@aws-sdk/*"],
      });
      return result.outputFiles[0].text;
    };

    const smsMonthlySpendLimitUsd = 50;
    const smsAllowedCountries = ["US"];
    const smsAccountGuard = new lambda.Function(this, "SmsAccountGuard", {
      functionName: "diveday-sms-account-guard",
      runtime: NODEJS_RUNTIME,
      handler: "index.handler",
      timeout: cdk.Duration.minutes(5),
      logGroup: new logs.LogGroup(this, "SmsAccountGuardLogs", {
        logGroupName: "/aws/lambda/diveday-sms-account-guard",
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      code: lambda.Code.fromInline(
        bundleLambdaHandler(path.join(__dirname, "sms-account-guard-handler.ts")),
      ),
    });
    smsAccountGuard.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "SetSmsSpendLimitAndCountryRules",
        // Account-level settings and a protect configuration this function
        // creates itself: none has an ARN to scope to before it exists.
        actions: [
          "sms-voice:SetTextMessageSpendLimitOverride",
          "sms-voice:CreateProtectConfiguration",
          "sms-voice:GetProtectConfigurationCountryRuleSet",
          "sms-voice:UpdateProtectConfigurationCountryRuleSet",
          "sms-voice:SetAccountDefaultProtectConfiguration",
          "sms-voice:DeleteAccountDefaultProtectConfiguration",
          "sms-voice:DeleteProtectConfiguration",
        ],
        resources: ["*"],
      }),
    );
    new cdk.CustomResource(this, "SmsAccountGuardSettings", {
      serviceToken: new cr.Provider(this, "SmsAccountGuardProvider", {
        onEventHandler: smsAccountGuard,
        logGroup: new logs.LogGroup(this, "SmsAccountGuardProviderLogs", {
          logGroupName: "/aws/lambda/diveday-sms-account-guard-provider",
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
      }).serviceToken,
      properties: {
        MonthlySpendLimitUsd: String(smsMonthlySpendLimitUsd),
        AllowedSmsCountries: smsAllowedCountries,
      },
    });

    // 11. Backup destinations: one bucket for the scheduled logical export's
    // per-shop bundles, and -- since 2026-08-15 -- a SECOND one for the
    // full-cluster dump S20 writes. See ADR 20260802-backup-and-restore-posture
    // for why S3 rather than a second Neon branch, ADR
    // 20260812-platform-database-dump for why the dump is not in this bucket,
    // and docs/engineering/backup-and-restore-runbook.md for the procedures
    // that write to and restore from both.
    //
    // Deliberately NOT the VisualRegressionBucket above: that one is
    // publicReadAccess, RemovalPolicy.DESTROY, and expires everything after 30
    // days - the exact opposite of every property a backup needs. (That ceiling
    // is a backstop; the daily pruner in section 21 is what actually reclaims,
    // and it is the only one of the two that knows which baselines are live.) This bucket
    // is the one resource in the stack that must survive a `cdk destroy`, so it
    // carries RETAIN; deleting production backups should require someone to go
    // do it deliberately, by hand, in the console.
    const backupBucketName = this.node.tryGetContext("backupBucketName") || "diveday-backups";

    const backupBucket = new s3.Bucket(this, "DatabaseBackupBucket", {
      bucketName: backupBucketName,
      versioned: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: "age-backups-into-colder-storage",
          enabled: true,
          // Current versions are never expired. Waiver records are legal
          // evidence and their retention is "indefinite" pending H-20260730-evidence-retention-period-deletion, so a
          // lifecycle rule must never be the thing that decides a bundle has
          // outlived its usefulness - that is a legal call, not a cost one.
          // Cost is managed by getting colder instead of by deleting:
          transitions: [
            {
              storageClass: s3.StorageClass.INFREQUENT_ACCESS,
              transitionAfter: cdk.Duration.days(30),
            },
            // Glacier *Instant* Retrieval, not Flexible/Deep: a restore happens
            // during an incident, and a multi-hour retrieval thaw would make
            // the backup useless exactly when it is needed.
            {
              storageClass: s3.StorageClass.GLACIER_INSTANT_RETRIEVAL,
              transitionAfter: cdk.Duration.days(90),
            },
          ],
          // Non-current versions exist only to survive an overwrite of a good
          // bundle by a bad one; 90 days is far longer than that mistake takes
          // to surface, and keeping them forever would double storage for no
          // recovery value.
          noncurrentVersionExpiration: cdk.Duration.days(90),
          // A multipart upload interrupted mid-flight bills for its parts
          // indefinitely and is not a usable backup.
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(7),
        },
        // There is no rule for the `dumps/` prefix this bucket held until
        // 2026-08-15, and that is a decision rather than an omission. The dumps
        // written before the split were left where they were (copying them
        // would have re-dated them and restarted their expiry clock), and for
        // one day a `drain-legacy-database-dumps` rule sat here to age them out
        // over roughly 70 days of versioned lifecycle. Then it went, because
        // H-20260814-production-database-disposable records that DiveDay is pre-pilot with no users and a disposable
        // database, so what is under that prefix is seeded demo data, not
        // anybody's password hash or medical answer, and it is not worth a rule
        // in this file or a reminder in anybody's queue. Those objects are
        // abandoned, which means they now stay until a human deletes them --
        // the command is in docs/engineering/backup-and-restore-runbook.md
        // section 2c. Nothing reachable from the app can read them: the bucket
        // is BLOCK_ALL, SSE-S3, enforceSSL, and the uploader credential that
        // ships to Vercel is write-only into `exports/`.
      ],
    });

    // The dump's own bucket, and the reason for it is the whole of ADR
    // 20260812-platform-database-dump's 2026-08-15 amendment. In short: the two
    // artifacts have almost nothing in common.
    //
    //                  exports/                    this bucket
    //   Writer         IAM user, key lives in      CodeBuild role that never
    //                  VERCEL                      leaves AWS
    //   Contents       per-shop bundles, no        the whole cluster: every
    //                  credentials by design       password hash, every
    //                                              medical answer
    //   Retention      never expires (H-20260730-evidence-retention-period-deletion makes   35 days, then gone
    //                  it a legal call)
    //   Restores a     no                          YES -- it is the only thing
    //   login                                      that does
    //
    // They shared a bucket until 2026-08-15, which made "remember to
    // prefix-scope this grant" the invariant holding the design up. Two of the
    // three grants remembered. The one that did not was the uploader's
    // arnForObjects("*") -- the one whose access key ships to a third party --
    // so a leaked Vercel environment could overwrite the one artifact that
    // restores a login, and S19 would have read the overwrite as a fresh dump.
    // That grant was narrowed on 2026-08-15; this bucket is the other half,
    // which makes the same mistake unrepresentable rather than merely reviewed:
    // no principal holding Vercel-resident credentials has any grant here at
    // all, so there is no prefix to remember.
    const databaseDumpBucketName =
      this.node.tryGetContext("dumpBucketName") || "diveday-database-dumps";

    const databaseDumpBucket = new s3.Bucket(this, "DatabaseDumpBucket", {
      bucketName: databaseDumpBucketName,
      // NOT versioned, and this is the one property that differs from the
      // bundle bucket for a reason other than blast radius.
      //
      // On a versioned bucket a lifecycle expiration deletes nothing: it writes
      // a delete marker and the bytes survive as a non-current version until
      // noncurrentVersionExpiration. "Kept 35 days, then deleted" was therefore
      // up to 70 days of every password hash in the platform -- exactly the
      // liability DUMP_RETENTION_DAYS is short in order to avoid, doubled by a
      // property nobody chose for this artifact. Unversioned, 35 days means 35
      // days, and the prefix drains on the day the runbook says it does.
      //
      // What versioning was buying here is gone with the shared bucket. It
      // insured against an overwrite of a good object by a bad one, and the
      // overwriter it was insuring against was a principal that should never
      // have been able to write a dump. The writer that remains holds no
      // DeleteObject and writes a date-stamped key, so the worst it can do is
      // replace TODAY's dump; last week's is a different key and untouched.
      versioned: false,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      // RETAIN for the bundle bucket's reason, only more so: this is the layer
      // that can restore a login, and a `cdk destroy` must not be able to take
      // it. See the backup-bucket-readoption manual action in S17, which now
      // covers both buckets.
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          // Deliberately unprefixed, unlike the bundles' rules next door: this
          // bucket holds dumps and nothing else, so everything in it expires. A
          // future artifact parked here outside `dumps/` should be caught by
          // the 35-day sweep rather than quietly outlive it.
          id: "expire-database-dumps",
          enabled: true,
          expiration: cdk.Duration.days(DUMP_RETENTION_DAYS),
          // Never transitioned to a colder class first: IA has a 30-day minimum
          // billing duration, so aging an object that expires before then costs
          // *more* than leaving it standard.
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
    });

    // Least-privilege uploader, same posture as S5's cdk-deployer: write-only.
    // It can create a new bundle and nothing else -- no GetObject, no
    // DeleteObject, no ListBucket. A leaked uploader credential therefore
    // cannot read a shop's exported waivers back out, and cannot destroy an
    // existing backup (versioning plus RETAIN cover the rest).
    //
    // Scoped to EXPORT_PREFIX, not to the whole bucket. Until 2026-08-15 this
    // said arnForObjects("*"), which reached the dumps/ prefix as well -- so a
    // leaked Vercel environment could overwrite the weekly pg_dump, the one
    // artifact that can restore a *login* (the per-shop bundles exclude
    // user_accounts, account_tokens and calendar_feeds by design, so restoring
    // from bundles alone gives every shop record and nobody who can sign in).
    // It could never read one, which is the property this whole design rests
    // on and which is unchanged; but S19's checkDump only asks whether a dated
    // prefix exists and is recent, so an overwritten dump read as a fresh one.
    //
    // The dump moved out of this bucket the same day, so this scoping is no
    // longer what stands between this credential and a live dump. It stays on
    // its own merits: a write-only credential that ships to a third party has
    // no business reaching anything it was not built to write, and the
    // abandoned pre-split dumps under dumps/ here are still out of its reach
    // for free.
    const backupUploaderUser = new iam.User(this, "BackupUploaderUser", {
      userName: BACKUP_UPLOADER_USER_NAME,
    });

    backupUploaderUser.addToPolicy(
      new iam.PolicyStatement({
        sid: "WriteBackupBundlesOnly",
        actions: ["s3:PutObject", "s3:AbortMultipartUpload"],
        resources: [backupBucket.arnForObjects(`${EXPORT_PREFIX}*`)],
      }),
    );

    new cdk.CfnOutput(this, "BackupBucketName", {
      value: backupBucket.bucketName,
      description:
        "Destination bucket for scheduled logical export bundles. Versioned, private, RETAIN -- see docs/engineering/backup-and-restore-runbook.md.",
    });

    new cdk.CfnOutput(this, "DatabaseDumpBucketName", {
      value: databaseDumpBucket.bucketName,
      description:
        "Destination bucket for the weekly full-cluster pg_dump (S20), separate from the export bundles since 2026-08-15 so that nothing holding Vercel-resident credentials has a grant on it. Unversioned, private, RETAIN, everything in it expires after 35 days -- see docs/engineering/backup-and-restore-runbook.md section 2c.",
    });

    // This credential now has a home: Vercel, read by the weekly
    // /api/cron/platform-backup route (ADR 20260812-platform-backup-runner).
    // It rode in the off-dotenv "nowhere yet" section from 2026-08-02 until
    // 2026-08-12, while the choice of runner was an open TODO(owner) in
    // docs/engineering/backup-and-restore-runbook.md S2.
    //
    // Safe to send to Vercel precisely because of how narrow it is: PutObject
    // and AbortMultipartUpload on this one bucket's objects, nothing else. It
    // cannot list the bucket, cannot read an object back, and cannot delete
    // one -- so a leak of the deployed environment cannot be turned into a
    // download of every shop's exported waivers, which is the property that
    // made write-only worth the inconvenience of not being able to check our
    // own work from the app. Checking the work is S19's job instead.
    const backupUploaderKey = mintAccessKey("BackupUploaderUserAccessKey", backupUploaderUser);
    envValues.PLATFORM_BACKUP_BUCKET = backupBucket.bucketName;
    envValues.PLATFORM_BACKUP_AWS_REGION = this.region;
    envValues.PLATFORM_BACKUP_AWS_ACCESS_KEY_ID = backupUploaderKey.id;
    envValues.PLATFORM_BACKUP_AWS_SECRET_ACCESS_KEY = backupUploaderKey.secret;

    // 11b. Media object storage (AWS-8): S3 bucket for course photos, diver recap
    // photos, dive site imagery, and shop logos -- replacing Vercel Blob with an S3
    // bucket inside the DiveDay AWS account.
    const mediaBucketName = this.node.tryGetContext("mediaBucketName") || "diveday-media";

    const mediaBucket = new s3.Bucket(this, "MediaStorageBucket", {
      versioned: true,
      bucketName: mediaBucketName,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.HEAD],
          allowedOrigins: ["*"],
          allowedHeaders: ["*"],
          maxAge: 86400,
        },
      ],
      lifecycleRules: [
        {
          id: "abort-incomplete-media-uploads",
          noncurrentVersionExpiration: cdk.Duration.days(30),
          enabled: true,
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(7),
        },
      ],
    });

    const mediaUploaderUser = new iam.User(this, "MediaUploaderUser", {
      userName: MEDIA_UPLOADER_USER_NAME,
    });

    mediaUploaderUser.addToPolicy(
      new iam.PolicyStatement({
        sid: "ManageMediaObjectsOnly",
        actions: [
          "s3:PutObject",
          "s3:DeleteObject",
          "s3:DeleteObjectVersion",
          "s3:AbortMultipartUpload",
        ],
        resources: MEDIA_WRITE_PREFIXES.map((prefix) => mediaBucket.arnForObjects(`${prefix}/*`)),
      }),
    );

    mediaUploaderUser.addToPolicy(
      new iam.PolicyStatement({
        sid: "ListMediaVersionsOnly",
        actions: ["s3:ListBucketVersions"],
        resources: [mediaBucket.bucketArn],
        conditions: {
          StringLike: { "s3:prefix": MEDIA_WRITE_PREFIXES.map((prefix) => `${prefix}/*`) },
        },
      }),
    );

    // Private evidence remains blocked at CloudFront. Only authorized server-side
    // document routes and export assembly read these three exact namespaces.
    mediaUploaderUser.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadPrivateEvidenceOnly",
        actions: ["s3:GetObject"],
        resources: [
          MEDICAL_CLEARANCE_PREFIX,
          "import-waivers",
          "import-receipts",
          "private-person-photos",
        ].map((prefix) => mediaBucket.arnForObjects(`${prefix}/*`)),
      }),
    );

    new cdk.CfnOutput(this, "MediaBucketName", {
      value: mediaBucket.bucketName,
      description:
        "Destination bucket for media uploads (course photos, recaps, dive sites, shop logos). S3-managed, private, RETAIN -- see AWS-8 in docs/architecture/aws-migration-dossier.md.",
    });

    // The read path. Without it every photo uploaded since the Vercel Blob
    // cutover answered 403 to every viewer: the bucket blocks all public access
    // and the uploader IAM user above does not even hold GetObject, while the
    // app stored the bucket's REST endpoint as each object's public URL. A
    // course photo, a diver's recap photo, a dive-site briefing image and a shop
    // logo were all unreadable to the person they were uploaded for (issue
    // #1013). The dossier billed this as delivered from the day it landed; only
    // the S3 half had shipped.
    //
    // **The bucket is not made public, and cannot be.** One flat bucket holds
    // the six public prefixes *and* `import-waivers/` and `import-receipts/` --
    // imported waiver scans and payment receipts, which are medical and
    // financial records read only server-side by the export bundler. Keys are
    // namespaced by content type, never by shop, and a random 16-byte suffix is
    // the only thing making one unguessable. A blanket public-read policy on
    // that bucket publishes the scans.
    //
    // So: an Origin Access Control, a bucket policy granting GetObject to this
    // distribution alone, and cache behaviours enumerating the six public
    // prefixes. The default behaviour answers 403 rather than reaching the
    // origin, which is what keeps `import-*` unreachable from the edge even
    // though it lives in the same bucket -- a new prefix is opt-in, not
    // opt-out, which is the direction a mistake should fail in.
    //
    // **Behind the account's CloudFront verification.** CloudFront refuses
    // CreateDistribution on an account with no distribution history until a
    // human-reviewed Support case lifts the gate (S17,
    // `cloudfront-account-verification`), and a stack that carries the
    // distribution regardless fails every deploy at this one resource and
    // rolls back -- taking the SES alarms, the log groups and every other
    // change on main down with it. So the distribution is behind the
    // `cloudfrontVerified` context value in cdk.json: `false` ships the bucket
    // and the uploader alone, with MEDIA_PUBLIC_URL_BASE pointing at the
    // bucket's REST endpoint, which answers 403 to every viewer, and is
    // honest about it in config/env-registry.mjs. The account cleared the gate
    // on 2026-09-03 and the committed value is now `true`; the flag survives
    // because it is what a *second* account -- a fresh deploy target, a
    // recreated one -- deploys behind while its own case is reviewed. A
    // committed value rather than a `--context` flag on the command line, so
    // the repo says which state the account is in and a deploy from the
    // workflow and a deploy from a laptop agree.
    const cloudfrontVerified = String(this.node.tryGetContext("cloudfrontVerified")) === "true";
    const mediaDomain = this.mediaDomainFromContext();
    const mediaDistribution = cloudfrontVerified
      ? this.buildMediaDistribution(mediaBucket, mediaDomain)
      : undefined;

    const mediaUploaderKey = mintAccessKey("MediaUploaderUserAccessKey", mediaUploaderUser);
    envValues.MEDIA_BUCKET_NAME = mediaBucket.bucketName;
    envValues.MEDIA_AWS_REGION = this.region;
    envValues.MEDIA_AWS_ACCESS_KEY_ID = mediaUploaderKey.id;
    envValues.MEDIA_AWS_SECRET_ACCESS_KEY = mediaUploaderKey.secret;
    // The distribution, never the bucket endpoint, once there is one: the bucket
    // answers 403 to everyone, and `isManagedStorageUrl` derives its allowlist
    // from this value, so a CDN domain needs no further change there. Before
    // verification the endpoint is the only URL there is, and the 403 is the
    // documented, pre-existing state (issue #1013).
    //
    // **A domain we own, when one is configured** (S11b's `mediaDomainName`).
    // `d111111abcdef8.cloudfront.net` is not a name DiveDay controls: it is an
    // identifier for one distribution, and a stack recreated, moved between
    // accounts or migrated between regions gets a different one. Every media URL
    // this app writes is stored *absolute* in the database, so that day is the
    // day every course photo, dive-site image, shop logo and recap picture ever
    // written breaks at once -- and worse than breaks, because
    // `managedStorageOrigins` only trusts the currently configured base, so the
    // rows also stop being recognised as our own storage, which is what gates
    // deletion and the ingest allowlist. A CNAME is the one thing that makes
    // the stored URL survive the distribution.
    envValues.MEDIA_PUBLIC_URL_BASE = mediaDistribution
      ? `https://${mediaDomain ?? mediaDistribution.distributionDomainName}`
      : `https://${mediaBucket.bucketName}.s3.${this.region}.amazonaws.com`;

    // 12. Address lookup for the settings address card - see ADR
    // 20260804-aws-location-address-lookup, amended by ADR
    // 20260811-address-is-one-search-box. Amazon Location Service's geo-places
    // Suggest, called *server-side* from a Next.js server action, which is the
    // whole reason this is an IAM user rather than the browser API key a Google
    // Places widget would need: the credential never reaches a browser, so
    // there is nothing to referrer-restrict and nothing spendable sitting in
    // client JavaScript.
    //
    // Its own user, not the SES or SNS one: least privilege means a geocoding
    // key can never send mail, and a mail key can never spend the geocoding
    // budget.
    const placesLookupUser = new iam.User(this, "PlacesLookupUser", {
      userName: "diveday-places-lookup",
    });
    placesLookupUser.addToPolicy(
      new iam.PolicyStatement({
        // Suggest only. Not Autocomplete, not Geocode, not GetPlace, not
        // SearchText, and nothing from the maps or routes families - the app
        // calls exactly one operation, so that is exactly what this identity
        // can do.
        //
        // It was `geo-places:Autocomplete` until 2026-08-11. **A stack still
        // holding the old statement answers every keystroke with
        // AccessDeniedException** once the app switches operations, which the
        // card reports as the same "address lookup isn't available right now"
        // an outage does - so `cdk deploy` has to land with (or before) the app
        // release, not after it. Nothing else in the app calls Autocomplete, so
        // the reverse order is safe: this policy may be widened early.
        actions: ["geo-places:Suggest"],
        // The geo-places API is resource-less for this call shape (there is no
        // place-index resource to scope to in the standalone Places API), so
        // the action list above is the actual boundary.
        resources: ["*"],
      }),
    );

    const placesLookupKey = mintAccessKey("PlacesLookupUserAccessKey", placesLookupUser);
    // Named, not inherited. Every other AWS credential here takes `this.region`,
    // This used to be a `us-east-1` literal, written when the stack was
    // environment-agnostic and its region was whatever the operator's profile
    // happened to point at -- an accident, so the address lookup pinned itself
    // rather than ride one. The region is a reviewed constant now
    // (config/aws-regions.mjs), so the reason is gone and the literal with it.
    //
    // What has not changed is the failure mode, which is why this still says
    // which region it calls rather than leaving the SDK to a default: the SDK
    // builds `geo-places.<region>.amazonaws.com` out of this string and there
    // is no ruleset check behind it, so a region that does not serve the API
    // fails in DNS on every keystroke -- no HTTP status, no AWS exception name,
    // nothing to read but "address lookup isn't available right now". If the
    // address card goes quiet after a region move, that is the first thing to
    // check: `aws geo-places search-text --query-text test --region <region>`.
    envValues.PLACES_AWS_REGION = this.region;
    envValues.PLACES_AWS_ACCESS_KEY_ID = placesLookupKey.id;
    envValues.PLACES_AWS_SECRET_ACCESS_KEY = placesLookupKey.secret;

    // 13. Observability: where the app's own log lines go, what is counted, and
    // what wakes somebody up. See ADR 20260806-cloudwatch-log-shipping and
    // docs/engineering/cloudwatch-observability-runbook.md.
    //
    // The gap this fills. DiveDay runs on Vercel, whose log view is a live tail
    // with about an hour of history and no query language. Sentry catches what
    // *throws*. Neither keeps what the app *decided*: a Stripe webhook refusing
    // a payment against a cancelled booking, a reminder that never sent, a prune
    // that failed one table. Those are `log()` lines on stdout, and until now
    // they were gone by the time anyone thought to look for them.
    //
    // Four resources, in the order a question gets answered: a group to keep the
    // lines, metric filters to count the ones worth counting, alarms to say so,
    // and a dashboard plus saved queries to look at afterwards.
    const appLogGroup = new logs.LogGroup(this, "AppLogs", {
      logGroupName: APP_LOG_GROUP_NAME,
      // A month: long enough to answer "what happened at last month-end", short
      // enough that the record of every payment decision is not an open-ended
      // liability. Same bounded posture as the SMS receipt groups in S10, and
      // the reason the group is declared here at all rather than left for the
      // shipper's first write to create - a group CloudWatch creates for you
      // never expires anything.
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const logShipperUser = new iam.User(this, "CloudWatchLogShipperUser", {
      userName: LOG_SHIPPER_USER_NAME,
    });
    logShipperUser.addToPolicy(
      new iam.PolicyStatement({
        // Append to streams in this one group, and nothing else. No
        // CreateLogGroup (which would let the app make an unexpiring group and
        // keep its own operational record forever), no Describe/Get/Filter
        // (this credential lives in a third party's environment and has no
        // business reading DiveDay's logs back), no Delete anything.
        actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
        resources: [`${appLogGroup.logGroupArn}:*`],
      }),
    );

    const logShipperKey = mintAccessKey("CloudWatchLogShipperAccessKey", logShipperUser);
    envValues.CLOUDWATCH_AWS_REGION = this.region;
    envValues.CLOUDWATCH_AWS_ACCESS_KEY_ID = logShipperKey.id;
    envValues.CLOUDWATCH_AWS_SECRET_ACCESS_KEY = logShipperKey.secret;
    // The literal, not `appLogGroup.logGroupName`: the latter synthesizes a
    // `Ref` token, and this value is read by a human out of the credentials
    // document as often as it is pasted into Vercel.
    envValues.CLOUDWATCH_LOG_GROUP = APP_LOG_GROUP_NAME;

    // Alarms land in the same mailbox as every other operational alert (S7's
    // cost guardrails, the in-app new-account and demo alerts, Sentry's issue
    // alerts). One inbox to watch is the whole point; a second alert channel
    // nobody reads is worse than no alarm.
    //
    // An SNS email subscription needs a confirmation click that no API can
    // perform, which is why this is one of the few things here that turns into
    // a manual action (S17, `confirm-observability-alarms`).
    const observabilityAlarms = new sns.Topic(this, "ObservabilityAlarms", {
      topicName: "diveday-observability-alarms",
      displayName: "DiveDay alarms",
    });
    observabilityAlarms.addSubscription(new subscriptions.EmailSubscription(alertEmail));
    const alarmAction = new cloudwatchActions.SnsAction(observabilityAlarms);

    // SMS spend, alarmed before the account spend limit is reached. Past the
    // limit AWS silently stops sending for the rest of the month, and every
    // reminder after that is dropped with nothing in the app to say so. AWS
    // publishes `SMSMonthToDateSpentUSD` itself, so this only watches it. The
    // limit is set by the account guard in S10, from the same constant.
    new cloudwatch.Alarm(this, "SmsMonthToDateSpendAlarm", {
      alarmName: "diveday-sms-month-to-date-spend",
      alarmDescription:
        `SMS spend this month has passed 80% of the $${smsMonthlySpendLimitUsd} account limit. ` +
        "At the limit AWS stops sending texts until the 1st. Check for a sending loop first, then raise the limit " +
        "(docs/engineering/sms-delivery-receipts-runbook.md, 'Spend limit and country rules').",
      metric: new cloudwatch.Metric({
        namespace: "AWS/SNS",
        metricName: "SMSMonthToDateSpentUSD",
        statistic: "Maximum",
        period: cdk.Duration.hours(1),
      }),
      threshold: smsMonthlySpendLimitUsd * 0.8,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      // No texts sent means no datapoint, and no spend.
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(alarmAction);

    // One registry row becomes a filter and a dashboard series, and optionally
    // an alarm. See
    // infra/lib/observability.ts for why the set is deliberately small.
    const signalMetrics = LOG_SIGNALS.map((signal) => {
      const filter = new logs.MetricFilter(this, `${signal.metricName}Filter`, {
        logGroup: appLogGroup,
        metricNamespace: METRIC_NAMESPACE,
        metricName: signal.metricName,
        filterPattern: logs.FilterPattern.literal(filterPatternFor(signal)),
        metricValue: "1",
        // Publish a 0 for a period the app logged in but this signal did not
        // match. Without it a metric filter emits nothing at all when things are
        // fine, so every graph is gappy and every alarm sits at
        // INSUFFICIENT_DATA - which reads identically to "the alarm is broken".
        defaultValue: 0,
      });
      // No `label` here, deliberately: a labelled metric forces CloudFormation
      // to render the alarm as a metric-math query rather than the flat
      // MetricName/Period form, which is harder to read in the console and in a
      // template diff. The dashboard adds the label where it is actually shown.
      const metric = filter.metric({
        statistic: "Sum",
        period: cdk.Duration.minutes(signal.periodMinutes),
      });
      if (signal.alarm !== false) {
        const alarm = new cloudwatch.Alarm(this, `${signal.metricName}Alarm`, {
          alarmName: alarmNameFor(signal),
          alarmDescription: alarmDescriptionFor(signal),
          metric,
          threshold: signal.threshold,
          evaluationPeriods: 1,
          comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          // A quiet app is a healthy app. `defaultValue` above covers the periods
          // the app logged anything at all; a genuinely idle period has no
          // datapoint, and treating that as breaching would page on a slow Tuesday.
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        });
        alarm.addAlarmAction(alarmAction);
      }
      return metric;
    });

    // SES's own bounce and complaint rates, alarmed at the line where AWS
    // starts a review (S8 sends; infra/lib/observability.ts says why the
    // thresholds are what they are). AWS publishes the metric; this only
    // watches it, so there is no filter and no custom metric to pay for.
    // SES's own bounce and complaint rates are alarmed in the email stack
    // (infra/lib/email-stack.ts), not here: `AWS/SES` publishes them in the
    // sending region, and an alarm cannot notify a topic in another one.

    // Core Web Vitals, read out of the `web_vital.reported` line the browser
    // beacon writes (ADR 20260806-cloudwatch-rum-and-vitals). Same machinery as
    // the counts above with one difference that matters: `metricValue` names a
    // *field* rather than the literal 1, so the metric carries the measurement
    // and the statistic below scores it.
    const vitalMetrics = WEB_VITAL_SIGNALS.map((signal) => {
      const filter = new logs.MetricFilter(this, `${signal.metricName}Filter`, {
        logGroup: appLogGroup,
        metricNamespace: METRIC_NAMESPACE,
        metricName: signal.metricName,
        filterPattern: logs.FilterPattern.literal(webVitalFilterPatternFor(signal)),
        metricValue: `$.${signal.field}`,
        // No `defaultValue` here, unlike the counts: a page view that reported
        // no INP did not score zero on it, and publishing a 0 would drag the
        // percentile down until the metric flattered the app.
      });
      // p75, not average: Core Web Vitals are scored at the 75th percentile
      // because a mean lets a fast majority hide a slow quarter, and the slow
      // quarter is the people giving up on a booking form.
      const metric = filter.metric({
        statistic: "p75",
        period: cdk.Duration.hours(1),
      });
      if (signal.alarm) {
        new cloudwatch.Alarm(this, `${signal.metricName}Alarm`, {
          alarmName: webVitalAlarmNameFor(signal),
          alarmDescription: `${signal.title} is past Google's "good" boundary. ${signal.response}`,
          metric,
          threshold: signal.goodThreshold,
          comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
          // Three hours, not one. A single slow hour on a young product is one
          // visitor on hotel wifi; a sustained regression is a deploy.
          evaluationPeriods: 3,
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        }).addAlarmAction(alarmAction);
      }
      return metric.with({ label: signal.title });
    });

    // **Undimensioned, deliberately.** A `dimensions: { Action: "$.action" }`
    // here publishes one billed custom metric per distinct action label --
    // $0.30 each per month, and this app has thirty-odd server actions, so the
    // registry's "one metric" becomes about $9/month the day mutations start
    // flowing (2026-09-01 cost audit, issue #1241). What it would buy is a
    // per-action breakdown of the same log lines the "Slowest mutations (p75)"
    // widget twenty lines below already ranks by action, on demand, for the
    // price of a query. So the metric is the aggregate trend -- the thing worth
    // watching over time -- and the ranking stays in Logs Insights, where a
    // reader deciding which mutation to optimise already looks.
    const mutationDurationFilter = new logs.MetricFilter(this, "MutationDurationFilter", {
      logGroup: appLogGroup,
      metricNamespace: METRIC_NAMESPACE,
      metricName: MUTATION_DURATION_SIGNAL.metricName,
      filterPattern: logs.FilterPattern.literal(mutationDurationFilterPattern()),
      metricValue: `$.${MUTATION_DURATION_SIGNAL.field}`,
    });
    const mutationDurationMetric = mutationDurationFilter.metric({
      statistic: "p75",
      period: cdk.Duration.hours(1),
    });

    // What a server render cost: statements sent, their summed time and wall time, each one
    // undimensioned metric for the reason the mutation filter above gives --
    // a `Route` dimension would bill one metric per route template, over a
    // hundred of them. The per-route ranking is the "Heaviest renders by
    // route" widget below, reading the same lines.
    const renderCostMetrics = RENDER_DB_QUERIES_SIGNAL.metrics.map((signal) =>
      new logs.MetricFilter(this, `${signal.metricName}Filter`, {
        logGroup: appLogGroup,
        metricNamespace: METRIC_NAMESPACE,
        metricName: signal.metricName,
        filterPattern: logs.FilterPattern.literal(renderDbQueriesFilterPatternFor(signal)),
        metricValue: `$.${signal.field}`,
      })
        .metric({ statistic: "p95", period: cdk.Duration.hours(1) })
        .with({ label: signal.title }),
    );

    // Amazon CloudWatch RUM: the session, geography, and device context the
    // metrics above cannot answer. The browser reaches it through a Cognito
    // identity pool, because `PutRumEvents` has to be callable by a visitor who
    // has not identified themselves and never will.
    const rumAppMonitorName = "diveday";
    const rumIdentityPool = new cognito.CfnIdentityPool(this, "RumIdentityPool", {
      identityPoolName: "diveday_rum",
      // The whole point: an anonymous visitor exchanges nothing for a
      // short-lived credential scoped to the one action below.
      allowUnauthenticatedIdentities: true,
    });

    const rumGuestRole = new iam.Role(this, "RumGuestRole", {
      roleName: "diveday-rum-guest",
      description: "Lets an anonymous browser session write RUM events, and nothing else.",
      assumedBy: new iam.FederatedPrincipal(
        "cognito-identity.amazonaws.com",
        {
          // Both conditions are load-bearing. The `aud` binds the role to *this*
          // identity pool, so a role ARN that leaks (and it does leak -- it ships
          // in the browser bundle) cannot be assumed through somebody else's
          // pool. The `amr` binds it to the unauthenticated flow, so it can
          // never be handed out as if it were an authenticated identity's role.
          StringEquals: { "cognito-identity.amazonaws.com:aud": rumIdentityPool.ref },
          "ForAnyValue:StringLike": { "cognito-identity.amazonaws.com:amr": "unauthenticated" },
        },
        "sts:AssumeRoleWithWebIdentity",
      ),
    });
    rumGuestRole.addToPolicy(
      new iam.PolicyStatement({
        // One action, one app monitor. This credential is public by
        // construction -- anyone can open the site and mint one -- so the only
        // meaningful bound is how little it can do. The worst an abuser
        // achieves is writing junk page views into this monitor's own data.
        actions: ["rum:PutRumEvents"],
        resources: [`arn:aws:rum:${this.region}:${this.account}:appmonitor/${rumAppMonitorName}`],
      }),
    );

    new cognito.CfnIdentityPoolRoleAttachment(this, "RumIdentityPoolRoles", {
      identityPoolId: rumIdentityPool.ref,
      roles: { unauthenticated: rumGuestRole.roleArn },
    });

    const rumAppMonitor = new rum.CfnAppMonitor(this, "RumAppMonitor", {
      name: rumAppMonitorName,
      // RUM refuses events whose Origin header is not listed. It is the only
      // server-side control on who may write here, so it is set to the app's
      // canonical host rather than left open.
      domain: new URL(webhookHost).hostname,
      // Off: RUM would otherwise create its own log group with no retention
      // policy, duplicating what S13's group already keeps under a bounded one.
      cwLogEnabled: false,
      appMonitorConfiguration: {
        identityPoolId: rumIdentityPool.ref,
        guestRoleArn: rumGuestRole.roleArn,
        allowCookies: false,
        enableXRay: false,
        // A tenth of sessions (issue #3652). RUM is the one per-event line on
        // the bill; geography and device mixes survive sampling, and the Core
        // Web Vitals alarms read /api/vitals, which is never sampled. The
        // browser passes its own rate (src/app/rum-client.tsx, default 0.1,
        // NEXT_PUBLIC_RUM_SAMPLE_RATE overrides) -- keep the two equal.
        sessionSampleRate: 0.1,
        // Performance only. Errors are Sentry's, and RUM's `http` telemetry
        // records request URLs -- which in this app include bearer-capability
        // paths (docs/engineering/capability-telemetry-runbook.md).
        telemetries: ["performance"],
      },
    });

    // Public by necessity: the browser is the only consumer, and none of the
    // four is a secret -- the identity pool hands the same credential to anyone
    // who loads the page, and it can do exactly one thing.
    envValues.NEXT_PUBLIC_RUM_APP_MONITOR_ID = rumAppMonitor.attrId;
    envValues.NEXT_PUBLIC_RUM_IDENTITY_POOL_ID = rumIdentityPool.ref;
    envValues.NEXT_PUBLIC_RUM_GUEST_ROLE_ARN = rumGuestRole.roleArn;
    envValues.NEXT_PUBLIC_RUM_REGION = this.region;

    // The one page to open when someone asks how the app is doing. Counts along
    // the top, trends underneath, and the raw lines at the bottom so a spike is
    // one scroll from the events that caused it rather than a separate console.
    const observabilityDashboard = new cloudwatch.Dashboard(this, "ObservabilityDashboard", {
      dashboardName: "DiveDay",
      defaultInterval: cdk.Duration.days(7),
    });
    observabilityDashboard.addWidgets(
      new cloudwatch.SingleValueWidget({
        title: "Last 7 days",
        metrics: signalMetrics.map((metric, index) =>
          metric.with({ label: LOG_SIGNALS[index]?.title }),
        ),
        width: 24,
        height: 4,
      }),
    );
    // Two graphs per row, in registry order, so adding a signal extends the page
    // rather than requiring a layout decision.
    for (let index = 0; index < signalMetrics.length; index += 2) {
      observabilityDashboard.addWidgets(
        ...signalMetrics.slice(index, index + 2).map(
          (metric, offset) =>
            new cloudwatch.GraphWidget({
              title: LOG_SIGNALS[index + offset]?.title,
              left: [metric],
              width: 12,
              height: 6,
            }),
        ),
      );
    }
    observabilityDashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: "Core Web Vitals (p75) -- timings",
        left: vitalMetrics.filter((_metric, index) => WEB_VITAL_SIGNALS[index]?.field !== "cls"),
        // Google's LCP boundary, drawn on the graph so a reader does not have to
        // remember it to know whether the line is where it should be.
        leftAnnotations: [{ value: 2_500, label: "LCP good <= 2.5s" }],
        width: 12,
        height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: "Cumulative Layout Shift (p75)",
        // Its own widget: CLS is a unitless fraction under 1 and would be a flat
        // line against milliseconds in the thousands.
        left: vitalMetrics.filter((_metric, index) => WEB_VITAL_SIGNALS[index]?.field === "cls"),
        leftAnnotations: [{ value: 0.1, label: "good <= 0.1" }],
        width: 12,
        height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: MUTATION_DURATION_SIGNAL.title,
        left: [mutationDurationMetric],
        width: 24,
        height: 6,
      }),
      new cloudwatch.GraphWidget({
        title: "Server render cost (p95)",
        // Statements on the left, milliseconds on the right: two units that
        // would flatten each other on one axis.
        left: renderCostMetrics.slice(0, 1),
        right: renderCostMetrics.slice(1),
        width: 24,
        height: 6,
      }),
    );
    observabilityDashboard.addWidgets(
      new cloudwatch.LogQueryWidget({
        title: "Slowest routes by LCP (p75)",
        logGroupNames: [APP_LOG_GROUP_NAME],
        queryLines: [
          "fields route, lcp",
          'filter event = "web_vital.reported" and ispresent(lcp)',
          "stats pct(lcp, 75) as lcpP75, count(*) as views by route",
          "sort lcpP75 desc",
          "limit 20",
        ],
        width: 24,
        height: 9,
      }),
      new cloudwatch.LogQueryWidget({
        title: "Slowest mutations (p75)",
        logGroupNames: [APP_LOG_GROUP_NAME],
        queryLines: [
          "fields @timestamp, action, durationMs",
          // No leading pipe: the widget joins these lines with one.
          'filter event = "mutation_duration.reported" and ispresent(durationMs)',
          "stats pct(durationMs, 75) as durationP75, count(*) as mutations by action",
          "sort durationP75 desc",
          "limit 40",
        ],
        width: 24,
        height: 9,
      }),
      new cloudwatch.LogQueryWidget({
        title: "Heaviest renders by route (p95)",
        logGroupNames: [APP_LOG_GROUP_NAME],
        queryLines: [
          "fields route, queries, ms, db_ms",
          `filter event = "${RENDER_DB_QUERIES_SIGNAL.event}"`,
          "stats pct(queries, 95) as queriesP95, pct(ms, 95) as msP95, pct(db_ms, 95) as dbMsP95, count(*) as renders by route",
          "sort msP95 desc",
          "limit 40",
        ],
        width: 24,
        height: 9,
      }),
      new cloudwatch.LogQueryWidget({
        title: "Handled errors, newest first",
        logGroupNames: [APP_LOG_GROUP_NAME],
        queryLines: [
          "fields @timestamp, event, @message",
          'filter level = "error"',
          "sort @timestamp desc",
          "limit 50",
        ],
        width: 24,
        height: 9,
      }),
      new cloudwatch.LogQueryWidget({
        title: "Event volume by code",
        logGroupNames: [APP_LOG_GROUP_NAME],
        queryLines: ["fields event", "stats count(*) as lines by event, level", "sort lines desc"],
        width: 24,
        height: 9,
      }),
    );

    // Saved Logs Insights queries: the free half of this, and where every event
    // code that did not earn a metric stays answerable. A query definition costs
    // nothing and is the difference between an operator picking a question off a
    // list at 6am and writing query syntax against a schema from memory.
    for (const query of SAVED_LOG_QUERIES) {
      new logs.CfnQueryDefinition(this, `LogQuery${queryConstructIdFor(query)}`, {
        name: query.name,
        queryString: query.queryString,
        logGroupNames: [APP_LOG_GROUP_NAME],
      });
    }

    new cdk.CfnOutput(this, "AppLogGroupName", {
      value: APP_LOG_GROUP_NAME,
      description:
        "CloudWatch Logs group the app ships its structured lines to. Set as CLOUDWATCH_LOG_GROUP; retention is one month.",
    });

    new cdk.CfnOutput(this, "ObservabilityAlarmTopicArn", {
      value: observabilityAlarms.topicArn,
      description: `SNS topic carrying the log-signal alarms. ${alertEmail} is subscribed by this stack and must confirm the subscription email once.`,
    });

    new cdk.CfnOutput(this, "ObservabilityDashboardUrl", {
      value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards/dashboard/${observabilityDashboard.dashboardName}`,
      description: "The CloudWatch dashboard built from infra/lib/observability.ts.",
    });

    new cdk.CfnOutput(this, "RumAppMonitorName", {
      value: rumAppMonitorName,
      description: `CloudWatch RUM app monitor (console: RUM -> ${rumAppMonitorName}). Its four NEXT_PUBLIC_RUM_* values are in the credentials document; all are public by design.`,
    });

    // 14. Retire the access keys this stack did not create.
    //
    // Before this stack minted keys, seven of its eight users had theirs made by
    // hand with `aws iam create-access-key`. CloudFormation neither knows about
    // those nor deletes them, so the deploy that adds a managed key leaves each
    // such user holding two -- **IAM's ceiling is two per user, hard and not
    // adjustable.** Rotation replaces a key create-then-delete, so the next
    // `CredentialSerial` bump would call `CreateAccessKey` against a full user
    // and fail with `LimitExceeded`, on the day someone is rotating *because*
    // something leaked. Nothing surfaces it in the meantime: the deploy that
    // creates the second key succeeds.
    //
    // This was a numbered manual step for one draft, and a manual step is the
    // wrong shape for it -- the whole hazard is that nobody knows it is armed.
    // Making revocation something the system does is also what makes "revoke and
    // re-create" a usable answer to any future exposure, rather than a procedure
    // whose first attempt fails.
    //
    // **Two safety properties, and they are the reason this is safe to automate:**
    //
    //  1. It never touches a user with fewer than two keys, so it can never
    //     leave an identity with none. Nothing to do is the common case.
    //  2. It keeps the *newest* key and deletes the rest. CloudFormation created
    //     its key seconds earlier and the dependency below guarantees that
    //     ordering, so the newest is always the managed one.
    //
    // Deliberately NOT re-run on rotation. Its properties name the users, not
    // the key ids, so bumping `CredentialSerial` does not re-invoke it. If it
    // did, it would delete the outgoing key during the same update in which
    // CloudFormation is already deleting it -- a race with the stack's own
    // cleanup, for no gain: after this has run once, every user holds exactly
    // one key and rotation has the room it needs natively.
    const accessKeyPruner = new lambda.Function(this, "AccessKeyPruner", {
      functionName: "diveday-access-key-pruner",
      runtime: NODEJS_RUNTIME,
      handler: "index.handler",
      timeout: cdk.Duration.minutes(2),
      logGroup: new logs.LogGroup(this, "AccessKeyPrunerLogs", {
        logGroupName: "/aws/lambda/diveday-access-key-pruner",
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      code: lambda.Code.fromInline(`
const { IAMClient, ListAccessKeysCommand, DeleteAccessKeyCommand } = require("@aws-sdk/client-iam");
const iam = new IAMClient({});

exports.handler = async (event) => {
  // Nothing to do on delete: the stack's own keys go with the stack, and a key
  // this function already removed is not ours to restore.
  if (event.RequestType === "Delete") return {};

  const retired = [];
  for (const userName of event.ResourceProperties.UserNames) {
    const { AccessKeyMetadata = [] } = await iam.send(new ListAccessKeysCommand({ UserName: userName }));
    // One key is the steady state. Never act on it - deleting the only
    // credential an identity has is the one outcome worse than the surplus.
    if (AccessKeyMetadata.length < 2) continue;
    const [newest, ...stale] = [...AccessKeyMetadata].sort(
      (a, b) => new Date(b.CreateDate).getTime() - new Date(a.CreateDate).getTime(),
    );
    console.log("keeping " + userName + "/" + newest.AccessKeyId);
    for (const key of stale) {
      await iam.send(new DeleteAccessKeyCommand({ UserName: userName, AccessKeyId: key.AccessKeyId }));
      console.log("retired " + userName + "/" + key.AccessKeyId);
      retired.push(userName + "/" + key.AccessKeyId);
    }
  }
  return { Data: { Retired: retired.join(" ") || "none" } };
};
`),
    });

    accessKeyPruner.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "RetireSurplusAccessKeys",
        actions: ["iam:ListAccessKeys", "iam:DeleteAccessKey"],
        // Only the eight identities this stack owns. It cannot reach a key on
        // any other user in the account, including a human's.
        resources: keyedUsers.map((keyedUser) => keyedUser.userArn),
      }),
    );

    const retireStrayAccessKeys = new cdk.CustomResource(this, "RetireStrayAccessKeys", {
      serviceToken: new cr.Provider(this, "AccessKeyPrunerProvider", {
        onEventHandler: accessKeyPruner,
        // The framework function's own group. `accessKeyPruner` already has a
        // bounded one; this is the wrapper around it, and it was the third
        // group in the account with no expiry.
        logGroup: new logs.LogGroup(this, "AccessKeyPrunerProviderLogs", {
          logGroupName: "/aws/lambda/diveday-access-key-pruner-provider",
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
      }).serviceToken,
      properties: {
        // The user list, and only the user list. See the note above on why the
        // serial is deliberately absent.
        UserNames: keyedUsers.map((keyedUser) => keyedUser.userName),
      },
    });

    // Must run after every key exists, or "keep the newest" would keep a
    // hand-minted one and delete the managed key that had not been created yet.
    for (const mintedKey of mintedKeys) retireStrayAccessKeys.node.addDependency(mintedKey);

    new cdk.CfnOutput(this, "RetiredAccessKeys", {
      value: retireStrayAccessKeys.getAttString("Retired"),
      description:
        "Access keys this deploy revoked because the identity held more than one -- the hand-minted keys that predate CloudFormation-managed ones. 'none' is the steady state.",
    });

    // 15. Stable root material for the app's three independent secrets.
    //
    // Secrets Manager can generate one random value in a CloudFormation
    // resource, not three. Keep one 64-character alphanumeric root in a
    // separate secret and derive the three 32-byte environment values with
    // HKDF in scripts/distribute-env.mjs. The derivation labels make the auth,
    // credential-sealing, and cron values independent while keeping creation
    // idempotent: a redeploy cannot silently invalidate Auth.js sessions,
    // stored WhatsApp credentials, or Vercel Cron authentication.
    //
    // The AWS-managed secrets-manager KMS key encrypts this at rest. A
    // customer-managed KMS key would add $1/month without improving the
    // single-account access boundary, so the explicit Deny for the inspection
    // identities remains the control that matters here.
    const appSecretSeed = new secretsmanager.Secret(this, "ApplicationSecretSeed", {
      secretName: APP_SECRET_SEED_NAME,
      description:
        "Stable root material from which scripts/distribute-env.mjs derives AUTH_SECRET and SECRET_ENCRYPTION_KEY. Never place this value in a deployed environment.",
      generateSecretString: {
        passwordLength: 64,
        excludePunctuation: true,
        requireEachIncludedType: true,
      },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Its own secret rather than a derivation of the seed above: the cron
    // dispatcher Lambda (S19b) reads this and must not be able to read the seed.
    const cronSecret = new secretsmanager.Secret(this, "CronSecret", {
      secretName: "diveday/cron-secret",
      description:
        "Bearer token the cron dispatcher presents to /api/cron/*, and the app's CRON_SECRET. Read by the dispatcher Lambda only; delivered to Vercel through the credentials document.",
      generateSecretString: {
        passwordLength: 64,
        excludePunctuation: true,
        requireEachIncludedType: true,
      },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    // 16. The credentials secret: one Secrets Manager secret holding a filled-in
    // `.env.example`.
    //
    // Every access key above is minted by CloudFormation and delivered here.
    // That is a reversal of the previous posture ("every IAM user mints its key
    // out of band so no secret lands in stack state"), and it is worth being
    // precise about why, because the old reasoning was half right:
    //
    //  - A `CfnAccessKey` secret is *not* readable from the template.
    //    `cloudformation:GetTemplate` returns the unresolved `Fn::GetAtt`, at
    //    both Original and Processed stages. What leaked it was putting it in a
    //    `CfnOutput` (S4), which `DescribeStacks` resolves. Outputs were the
    //    hole, not CfnAccessKey.
    //  - Minting by hand did not avoid the secret; it moved it into a terminal
    //    scrollback and a human's memory, once, unrecoverably. Lose it and the
    //    only recovery is minting another key and re-pasting it everywhere.
    //  - CloudFormation-owned keys can be rotated by deploying (`Serial`), which
    //    is the only reason rotation stops being a thing nobody does.
    //
    // The trade taken in exchange: removing a key's construct from this stack
    // *deletes the key*, breaking anything still holding it, where a hand-minted
    // key would have survived untouched. That is the correct default -- a
    // credential this file no longer describes should stop working -- but it is a
    // sharp edge and it is why S16's checklist carries a rotation entry.
    //
    // One secret, not eight. Secrets Manager bills $0.40 per secret per month
    // and has no free tier at all, so eight would be $3.20 of fixed monthly
    // cost. Be honest that this argument got weaker twice: against the
    // $5 budget this was written for, $3.20 was most of the cap and would have
    // fired the 50% and 80% notifications every month on cost that never
    // changes; against today's $90 cap and $18.55 floor it is under 4% of one
    // and 7% of the other, which is affordable rather than disqualifying. One
    // secret is still the right call, but now on the
    // simpler ground that eight hand-off documents for one operator to read is
    // worse ergonomics, not because the money forbids it. The cost is granularity:
    // whoever can read this reads all of it, and there is no per-credential read
    // scope. On a single-operator account that distinction is theoretical - the
    // same person holds account admin either way.
    //
    // **Exactly one additional principal is granted read** -- GitHubActionsCdkDeployRole
    // (S18), scoped to this secret's own ARN and nothing else -- and it is worth
    // being exact about what that does and does not buy.
    //
    // It bounds the read-only MCP users (S6) completely: they carry an explicit
    // Deny, and a Deny beats any Allow.
    //
    // It does *not* bound the deployer (S5), and saying otherwise would be the
    // same species of false comfort this whole change exists to remove. The
    // deployer can assume `cdk-<qualifier>-deploy-role`, and a plain
    // `cdk bootstrap` - which is what `pnpm infra:bootstrap` runs - leaves the
    // CloudFormation execution role at AdministratorAccess, because
    // `--cloudformation-execution-policies` defaults to empty and the bootstrap
    // template's own default applies. A holder of the deployer key can therefore
    // deploy a one-resource stack that reads this secret. Withholding
    // `grantRead` costs them a step, not the capability. What would actually
    // bound it is bootstrapping with scoped execution policies - a manual
    // action, and named as one in S17.
    //
    // That reach is why the deployer's own key is the one credential in the
    // document marked workstation-only: it is the key that yields all the
    // others, so the fewer places it sits, the better.
    //
    // The account owner reads the secret with their administrator profile, or in
    // the console. It is also a hand-off point for CI: once a human has approved
    // the infra-deploy GitHub Environment (S18), `pnpm infra:deploy` reads this
    // same secret with the OIDC-assumed deploy role to run the post-deploy wizard
    // non-interactively (ADR 20260811-ci-deploy-full-wizard) -- a narrower reach
    // than the deployer's own already has, and one the resource-scoped Allow below
    // cannot widen past this one secret.
    // Built from the name rather than read off the construct: the topic is in
    // the email stack, in another region, and an ARN assembled from two
    // constants is a cheaper joint than a cross-region reference -- which would
    // have shuttled it through an SSM parameter and made these two stacks
    // deploy in a fixed order.
    envValues.SES_SNS_TOPIC_ARN = this.formatArn({
      service: "sns",
      region: SES_REGION,
      resource: SES_EVENT_TOPIC_NAME,
    });
    envValues.SMS_SNS_TOPIC_ARN = smsDeliveryReceipts.topicArn;
    // The generated seed is resolved by CloudFormation into this hand-off
    // document. It never appears in a stack output, and the distribution
    // helper consumes it locally before making target-specific dotenv files.
    envValues.APP_SECRET_SEED = appSecretSeed.secretValue.unsafeUnwrap();
    // The cron bearer token has its own secret (S19b), so the dispatcher Lambda
    // never holds the seed the session and credential-sealing keys come from.
    envValues.CRON_SECRET = cronSecret.secretValue.unsafeUnwrap();

    // Not assigned: nothing else in the stack references it. Read access is
    // granted to no principal (see above), and the output below names the secret
    // from the constant rather than from `Secret.secretName` -- which, without
    // the `parseOwnedSecretName` feature flag, renders as "split the ARN on '-'
    // and take the first piece" and is only correct while the name has no hyphen.
    const credentialsSecret = new secretsmanager.Secret(this, "CredentialsEnvDocument", {
      secretName: CREDENTIALS_SECRET_NAME,
      description:
        "Filled-in application .env.example plus named-profile credentials and the seed used locally to derive the three app secrets. pnpm infra:deploy automatically writes .env.local, .env.vercel, and .env.github; the deployer key stays only in its workstation profile block.",
      // The IAM keys are the system of record; this is a copy of them for a
      // human. Once the stack is gone the users and their keys are gone too, so
      // retaining the document would leave a file of dead credentials that still
      // looks live. CloudFormation deletes secrets with ForceDeleteWithoutRecovery,
      // so there is also no 7-30 day window blocking a redeploy of the same name.
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      // Not `secretObjectValue`: that renders a flat JSON object, and the
      // destination format here is dotenv. The string carries CloudFormation
      // tokens (`Fn::GetAtt` on each access key), which is what `unsafePlainText`
      // is for - it is the escape hatch for a value assembled from references,
      // and CDK resolves the tokens into an `Fn::Join` at synth. No plaintext
      // credential exists anywhere in this repo or in the template.
      secretStringValue: cdk.SecretValue.unsafePlainText(
        renderCredentialsDocument({
          template: readEnvExample(),
          values: envValues,
          secretName: CREDENTIALS_SECRET_NAME,
          offDotenv: offDotenvCredentials,
        }),
      ),
    });

    new cdk.CfnOutput(this, "CredentialsSecretName", {
      value: CREDENTIALS_SECRET_NAME,
      description:
        "Secrets Manager secret holding filled-in application env and named workstation profiles. Read access is granted to no principal other than GitHubActionsCdkDeployRole (S18, scoped to this secret's own ARN); everyone else uses an administrator profile.",
    });

    // 17. Only first-run account approvals that no CLI can truthfully perform.
    // The deploy wrapper handles workstation actions as an interactive wizard,
    // so those do not become an exhausting post-deploy checklist.
    //
    // The previous version of this output listed five SES steps and called
    // itself "steps this stack cannot perform". It omitted six of the seven
    // credential hand-offs, thirteen environment variables, the SNS SMS sandbox
    // and spend-limit gate, the account-level S3 Block Public Access toggle, and
    // Cost Explorer enablement - and named a capability limit where the real
    // reason was a policy choice, which is how the reg-suit exception in S4 went
    // unnoticed for so long. Each entry below states its own `why`, so a step
    // whose reason is "we chose to" reads differently from one that is
    // structurally impossible.
    //
    // Grouped by category rather than emitted one output per action: a dozen
    // keys would bury the rest of the deploy summary, and each group stays well
    // inside CloudFormation's 4096-character output-value ceiling (asserted in
    // infra/lib/manual-actions.test.ts).
    const availableManualActions: readonly ManualAction[] = [
      {
        id: "apple-wallet-credentials",
        title: "Enroll in Apple Developer and create the departure Pass Type ID certificate",
        category: "Credentials",
        when: "once before enabling Apple Wallet, and when its certificate expires or is revoked",
        why: "Apple Developer Program membership has a yearly fee and requires the account owner's acceptance. Only the human account owner can create the Pass Type ID and download its signing identity; this stack never holds their Apple login.",
        run: [
          "In the Apple Developer account, enroll in the Developer Program, register pass.app.diveday.departure as a Pass Type ID, and issue its certificate using a locally generated CSR. Export the certificate and private key as PEM; keep the private key in approved secret storage.",
        ],
        produces:
          "APPLE_PASS_TYPE_ID, APPLE_TEAM_ID, APPLE_PASS_CERTIFICATE_PEM, APPLE_PASS_KEY_PEM and, for an encrypted key, APPLE_PASS_KEY_PASSPHRASE.",
        store:
          "The named keys in the owner's .env.manual, distributed to Vercel by the existing environment workflow. Never paste key material into GitHub, a PR or a chat.",
        verify: [
          "After the owner enables the keys, add a pass on a real iPhone and rehearse a changed departure. The same Pass Type ID certificate authenticates APNs; no separate push credential is needed.",
        ],
        note: "#4208 tracks the human action. The saved arrival card remains available. AUTH_SECRET rotation invalidates new-download derivation; an existing installed pass keeps its own hashed credential until it is replaced or erased.",
      },
      {
        id: "google-wallet-credentials",
        title: "Create a Google Wallet issuer and grant a service account issuer access",
        category: "Credentials",
        when: "once before enabling Google Wallet, and on service-account key rotation",
        why: "The Wallet issuer account, its production approval and the service account's issuer access require the owner's Google Pay and Wallet Console. This stack cannot accept account terms or approve its own issuer.",
        run: [
          "Create the issuer in Google Pay and Wallet Console. Create a service account, grant the Wallet Object Issuer role and add its email to the issuer's access list. Create its JSON key and keep it in approved secret storage.",
        ],
        produces:
          "GOOGLE_WALLET_ISSUER_ID and GOOGLE_WALLET_SERVICE_ACCOUNT_JSON (the complete key file as one JSON string).",
        store:
          "The two named keys in the owner's .env.manual, distributed to Vercel by the existing environment workflow. Never commit or post the service-account key.",
        verify: [
          "After the owner enables the keys, add a departure on an Android device and rehearse a changed departure and cancellation. The generic class is inserted on first use; an existing class is reused.",
        ],
        note: "#4208 tracks the human action. Native routes stay disabled until both values exist; the saved arrival card remains available.",
      },

      {
        id: "aws-cli-admin-profile",
        title: "Install the AWS CLI and configure an administrator profile",
        category: "Prerequisites",
        when: "once per workstation",
        why: "Bootstrapping an account and reading the credentials secret both need a credential that predates this stack. The cdk-deployer user it creates cannot do either.",
        run: ["aws configure --profile diveday-admin"],
        store: "~/.aws/credentials, under the profile name you passed above.",
        note: "The only long-lived administrator credential in this picture. Everything else in the checklist exists to replace a use of it, so it should be reached for rarely and stored like it matters.",
      },
      {
        id: "cdk-bootstrap",
        title: "Bootstrap the account for CDK",
        category: "Prerequisites",
        when: "once per account, and once per region in DEPLOY_REGIONS",
        why: "CDK deploys through four roles that a bootstrap stack provisions. S5's deployer holds sts:AssumeRole on exactly those four ARNs and nothing else, so without them it can deploy nothing. The wrapper opens aws login if needed, reads the signed-in profile's AWS account, asks you to confirm it, then sets the account-level S3 public-access configuration the visual-report bucket needs.",
        run: ["pnpm infra:bootstrap"],
        produces:
          "The cdk-<qualifier>-{deploy,file-publishing,image-publishing,lookup}-role roles, in each region this app deploys into.",
        verify: [
          ...DEPLOY_REGIONS.map(
            (region) =>
              `aws ssm get-parameter --name /cdk-bootstrap/hnb659fds/version --region ${region}`,
          ),
          "aws s3control get-public-access-block --account-id <12-digit-account-id> --query PublicAccessBlockConfiguration",
        ],
        note: "The wrapper requires you to type the resolved account id; in a non-interactive terminal pass --confirm-account <12-digit-account-id>. It does not require a root-user credential: programmatic root credentials are a security regression. The account-level Block Public Access change permits public buckets but does not itself make any bucket public; an AWS Organizations policy can still prohibit it. If you bootstrap with --qualifier, infra-stack.ts S5 builds the four role ARNs from the @aws-cdk/core:bootstrapQualifier context value -- set it to match, or the deployer's AssumeRole silently matches nothing. --cloudformation-execution-policies defaults to empty, so pass scoped policies here to avoid an administrator-equivalent deployer credential. The wrapper bootstraps every region in DEPLOY_REGIONS in one run (config/aws-regions.mjs); a region left unbootstrapped surfaces as an sts:AssumeRole failure on a role name ending in it, which reads as a broken trust policy rather than an unfinished prerequisite.",
      },
      {
        id: "cloudfront-account-verification",
        title: "Get the account verified for CloudFront",
        category: "Prerequisites",
        when: "once per account, before the first deploy, on any account that has never held a CloudFront distribution",
        why: "CloudFront holds accounts with no distribution history behind an anti-abuse verification gate that only a human-reviewed AWS Support case lifts. There is no API, and it is not an IAM condition -- the deployer can hold cloudfront:* and CreateDistribution still answers 403 AccessDenied, so nothing in this stack or its roles can be edited to get past it.",
        run: [
          "AWS Support -> Create case -> Account and billing, service CloudFront, quoting the CreateDistribution error and its Request ID verbatim.",
        ],
        produces:
          "MediaDistribution (infra-stack.ts S11b) can be created. Until then the stack ships without it: cdk.json carries cloudfrontVerified: false, and every course photo, recap photo, dive-site image and shop logo answers 403 (issue #1013) -- the state the account is in either way. This account cleared the gate on 2026-09-03 and the committed value is true; the step stands for the next account, not this one.",
        verify: [
          "aws cloudfront list-distributions --query DistributionList.Quantity  (AccessDenied means not yet; a number means verified)",
        ],
        onFailure:
          "If a deploy was attempted with cloudfrontVerified: true before verification, clear the rolled-back stack before retrying: a first-ever deploy lands in ROLLBACK_COMPLETE, which CloudFormation cannot update, so aws cloudformation delete-stack --stack-name diveday-infra first. A later deploy lands in UPDATE_ROLLBACK_COMPLETE and is retryable as-is.",
        note: "File it early -- an account-and-billing case carries no support-plan charge, so Basic Support can raise it, but the review takes hours to days and nothing else in the checklist shortens that wait; a case that has sat a week is stuck rather than pending, and a reply on it re-queues it where a second case gets closed as a duplicate. Once verified, flip cloudfrontVerified to true in cdk.json in a pull request and deploy; that is the whole re-enable, and the committed value is what keeps a workflow deploy and a laptop deploy in the same state. The flag exists because CloudFront's refusal is loud rather than silent: with the distribution in the template, an unverified account fails the entire deploy at that one resource and rolls back every other change with it. There is still no second read path -- the media bucket blocks all public access and the flag never opens it.",
      },
      {
        id: "github-actions-cdk-oidc",
        title: "Authorize GitHub Actions to run cdk diff/deploy",
        category: "Credentials",
        when: "once, after the first deploy of this stack, and again if the deploy role's required reviewer needs to change",
        why: "The role ARNs and the required-reviewer approval gate both live on GitHub, not AWS -- this stack has no credential for GitHub's API. `pnpm infra:deploy`'s post-deploy wizard offers both as yes/no prompts right after a successful deploy (scripts/post-deploy-wizard.mjs), each a thin wrapper around the two commands below. Both need a gh-authenticated workstation, which is why this stays a wizard prompt rather than something CloudFormation could do -- GitHubActionsCdkDeployRole's trust policy (infra-stack.ts S18) only ever hands an OIDC token to a job that references the infra-deploy environment, so nothing runs until this has happened at least once.",
        run: [
          "node scripts/sync-github-cdk-ci-vars.mjs < <(printf 'AWS_CDK_DIFF_ROLE_ARN=%s\\nAWS_CDK_DEPLOY_ROLE_ARN=%s' <GitHubActionsCdkDiffRoleArn output> <GitHubActionsCdkDeployRoleArn output>)",
          "node scripts/sync-github-cdk-ci-environment.mjs",
        ],
        produces:
          ".github/workflows/infra.yml's diff job can assume a role on any pull request; its deploy job can only obtain one once a required reviewer approves a run against the infra-deploy environment.",
        store:
          "GitHub repo Settings -> Environments (infra-deploy) and Settings -> Secrets and variables -> Actions -> Variables (AWS_CDK_DIFF_ROLE_ARN, AWS_CDK_DEPLOY_ROLE_ARN) -- the CfnOutputs are GitHubActionsCdkDiffRoleArn and GitHubActionsCdkDeployRoleArn.",
        verify: [
          'Open a pull request that touches infra/ and confirm the "cdk synth + diff" check posts a PR comment.',
          'Actions -> Infra -> Run workflow, command: deploy -- confirm the run stops at "Review pending deployments" until approved.',
        ],
        note: "The role ARNs are stored as repository variables, not secrets: they are identifiers, not credentials, and a secret's value is redacted from logs, which would make a failed sts:AssumeRoleWithWebIdentity impossible to read. Re-running the environment prompt only ever adds the current gh user as a reviewer -- it never removes anyone else's approval right, so adding a second reviewer is a manual GitHub-side edit.",
      },
      {
        id: "restore-drill-role-variable",
        title: "Give the restore drill its AWS role",
        category: "Credentials",
        when: "once, after the first deploy that includes GitHubActionsRestoreDrillRole",
        why: "The role ARN is a GitHub environment variable and this stack has no credential for GitHub's API. The drill's role can read every database dump, so the variable lives on the restore-drill environment only, never on the repository, where any workflow could read it.",
        run: [
          "gh variable set RESTORE_DRILL_ROLE_ARN --env restore-drill --repo AaronBuxbaum/diveday --body <GitHubActionsRestoreDrillRoleArn output>",
        ],
        produces:
          ".github/workflows/restore-drill.yml passes its first step and can list and read dumps/ in the dump bucket.",
        store:
          "GitHub repo Settings -> Environments (restore-drill) -> Environment variables (RESTORE_DRILL_ROLE_ARN) -- the CfnOutput is GitHubActionsRestoreDrillRoleArn.",
        verify: [
          "gh variable list --env restore-drill --repo AaronBuxbaum/diveday -- RESTORE_DRILL_ROLE_ARN is listed.",
          "gh api repos/AaronBuxbaum/diveday/environments/restore-drill --jq '.protection_rules, .deployment_branch_policy' -- a required_reviewers rule is listed and the branch policy admits main only (custom_branch_policies true, with a single branch policy named main). If either is missing, Aaron must fix it before the first run: the role can read every dump.",
        ],
        note: "The role trusts the restore-drill environment, and only that environment's branch rule (main alone) and required reviewer keep a pushed branch from assuming it. Check both before the first run (docs/engineering/backup-and-restore-runbook.md, 'Monthly restore drill').",
      },
      {
        id: "ci-github-admin-token",
        title: "Mint a GitHub token for the CI deploy job's own gh CLI calls",
        category: "Credentials",
        when: "once, before the first CI-run post-deploy wizard, and again if the token expires or is revoked",
        why: "The default GITHUB_TOKEN a workflow run receives cannot manage repository secrets or variables -- those need the Secrets/Variables permissions, which are not among the ones the `permissions:` key in a workflow file can grant it (its whole list is actions, artifact-metadata, attestations, checks, code-quality, contents, deployments, discussions, id-token, issues, packages, pages, pull-requests, security-events, statuses, vulnerability-alerts). The wizard's GitHub steps that run in CI (sync-github-secrets.mjs, sync-github-cdk-ci-vars.mjs) use the gh CLI, which needs a token that actually holds those scopes -- and minting one is an account-level action no CLI can perform on its own behalf.",
        run: [
          "GitHub -> Settings -> Developer settings -> Fine-grained tokens -> Generate new token, scoped to this repository only, with Secrets (read/write) and Variables (read/write) repository permissions -- not Actions, which none of the wizard's gh calls use, and deliberately not Administration: the one step that would need it (the infra-deploy environment sync) is workstation-only and skipped in CI, ADR 20260812-env-sync-is-workstation-only.",
          "gh secret set GH_TOKEN --env infra-deploy",
        ],
        produces:
          ".github/workflows/infra.yml's deploy job can export it as GH_TOKEN so the gh CLI the post-deploy wizard shells out to is authenticated with admin-level repository access, matching what a workstation operator's own `gh auth login` already provides.",
        store:
          "GitHub repo Settings -> Environments -> infra-deploy -> Environment secrets -> GH_TOKEN. On the environment rather than the repository, so it exists only for the one job the required-reviewer approval already gates.",
        verify: [
          "Actions -> Infra -> Run workflow, command: deploy -- after approval, confirm the run's log shows the wizard's GitHub steps succeeding rather than gh reporting 403/Resource not accessible.",
        ],
        note: "This token is a materially broader credential than AWS_CDK_DIFF_ROLE_ARN/AWS_CDK_DEPLOY_ROLE_ARN (identifiers, not secrets) -- it can rewrite this repository's Actions secrets, variables, and environment protection rules. It is reachable only from the deploy job, which is itself gated by the infra-deploy environment's required-reviewer approval (ADR 20260811-ci-deploy-full-wizard).",
      },
      {
        id: "ci-vercel-deploy-token",
        title: "Mint a Vercel token and link the project for the CI deploy job",
        category: "Credentials",
        when: "once, before the first CI-run post-deploy wizard, and again if the token is revoked",
        why: "The wizard's Vercel steps (import-vercel-env.mjs, `vercel --prod --archive=tgz`, the SES DNS records) shell out to the Vercel CLI, which needs both a token and to know which Vercel project/org it is acting on. A workstation operator supplies both by having run `vercel login` and `vercel link` once, interactively, out of band -- neither has an unattended CLI equivalent.",
        run: [
          "Vercel -> Account Settings -> Tokens -> Create, scoped to the team that owns the project.",
          "gh secret set VERCEL_TOKEN --env infra-deploy",
          "vercel link (once, on any workstation, against the same project) to read .vercel/project.json's orgId/projectId, then: gh secret set VERCEL_ORG_ID --env infra-deploy --body <orgId>; gh secret set VERCEL_PROJECT_ID --env infra-deploy --body <projectId>",
        ],
        produces:
          "The deploy job can export VERCEL_TOKEN/VERCEL_ORG_ID/VERCEL_PROJECT_ID so every `vercel` CLI call in the wizard runs unattended against the right project instead of prompting to link one.",
        store:
          "GitHub repo Settings -> Environments -> infra-deploy -> Environment secrets -> VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID. The two ids are identifiers rather than credentials and would work as variables; they are secrets here so all four of the deploy job's wizard values live in one place, at the cost of being redacted from logs.",
        verify: [
          "Actions -> Infra -> Run workflow, command: deploy -- after approval, confirm the wizard's Vercel steps push/deploy rather than the CLI reporting 'no project linked'.",
        ],
        note: "A revoked or expired token fails the wizard's Vercel steps loudly (a nonzero `vercel` exit code fails the job) rather than silently skipping them, since scripts/infra-deploy.mjs propagates the wizard's own exit status.",
      },
      {
        id: "preview-deploy-token",
        title: "Give the on-demand preview workflow its own Vercel credentials",
        category: "Credentials",
        when: "once, before the first `preview` label or `/preview` comment on a pull request. Skippable: nothing else needs it, and production deploys are unaffected",
        why: "`vercel.json`'s git.deploymentEnabled turns automatic preview deployments off for every branch but main -- roughly three of every four Vercel builds, none of which anything in this repository consumed. .github/workflows/preview.yml is the door back in, and it shells out to the Vercel CLI, which needs the same token and project ids the deploy job uses. It cannot read infra-deploy's copies: that environment carries a required-reviewer approval, which is correct for a production deploy and would make an on-demand preview useless -- somebody would have to approve a run to look at a branch.",
        run: [
          "Create or update the GitHub `preview-deploy` environment with a custom deployment branch policy allowing only `main`. Both preview workflow triggers run on the default branch, even though the resolved pull request SHA is what gets uploaded.",
          "Do not reuse the production deploy token. Create a separate project-scoped token for an account whose Vercel role can deploy previews but lacks Full Production Deployment. See https://vercel.com/docs/rbac/access-roles and https://vercel.com/docs/rest-api#creating-an-access-token; availability depends on the team's plan and roles.",
          "gh secret set VERCEL_TOKEN --env preview-deploy",
          "gh secret set VERCEL_ORG_ID --env preview-deploy --body <orgId>; gh secret set VERCEL_PROJECT_ID --env preview-deploy --body <projectId> -- the same two ids as ci-vercel-deploy-token, read from .vercel/project.json.",
          "Create the `preview` label on the repository if it does not exist: gh label create preview --description 'Deploy a Vercel preview on every push to this pull request'.",
        ],
        produces:
          "Labelling a pull request `preview`, or commenting `/preview` on one, deploys it to a Vercel preview URL and comments the link back. The label is sticky: while it is on, every push to that pull request previews again.",
        store:
          "GitHub repo Settings -> Environments -> preview-deploy -> Environment secrets -> VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID. Use a custom deployment branch policy allowing only `main` and no required reviewer. The branch policy prevents a pull request's own workflow from accessing this environment; it does not restrict the resolved source SHA the trusted preview workflow uploads.",
        verify: [
          "Confirm `gh api repos/AaronBuxbaum/diveday/environments/preview-deploy --jq .deployment_branch_policy` reports custom branch policies, and its deployment-branch-policies endpoint lists only `main`.",
          "Confirm the token owner's project and team roles do not include production deployment, promotion or rollback, then label an open pull request `preview` -- the Preview workflow should run and comment a URL. Without the secrets it fails naming the one that is empty, rather than at an opaque Vercel CLI error.",
        ],
        note: "The branch policy and restricted token are both required before enabling this workflow. Project scope alone does not prevent production deployment: the token inherits its owner's role. Preview source builds on Vercel and can read the project's Preview environment variables; scope those separately. The workflow checks `author_association` before acting on a `/preview` comment because anyone can comment; labelling and pushing already require write access.",
      },
      {
        id: "production-deploy-gate",
        title: "Give the production deploy gate its Vercel credentials, then turn it on",
        category: "Credentials",
        when: "once, at the pilot shop's first real booking (H-20261021-deploy-gate-from-first), and again if the token is revoked. Skippable until then: with DEPLOY_REQUIRES_GREEN unset, every push to main deploys as before",
        why: "With the gate on, Vercel's push-triggered production build cancels itself and .github/workflows/deploy-gate.yml deploys each commit only after its CI on main is green, with the Vercel CLI. That needs a Vercel token and the project ids, and the switch itself has to be set on both GitHub and Vercel, because Vercel cannot read a GitHub variable. No CLI here can mint the token.",
        run: [
          "Mint a token for this environment alone: Vercel -> Account Settings -> Tokens -> Create, scoped to the team that owns the project. Never reuse the preview-deploy-token one: the preview job runs pull request code, and any token that can deploy the project can deploy production around the gate.",
          "Create the environment restricted to main: gh api -X PUT repos/AaronBuxbaum/diveday/environments/production-deploy -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'; then gh api -X POST repos/AaronBuxbaum/diveday/environments/production-deploy/deployment-branch-policies -f name=main -f type=branch",
          "gh secret set VERCEL_TOKEN --env production-deploy",
          "gh secret set VERCEL_ORG_ID --env production-deploy --body <orgId>; gh secret set VERCEL_PROJECT_ID --env production-deploy --body <projectId> -- the same two ids as ci-vercel-deploy-token, read from .vercel/project.json.",
          "vercel env add DEPLOY_REQUIRES_GREEN --environment production (value: true, not sensitive: the workflow reads the value back) -- from here, pushes to main stop deploying.",
          "gh variable set DEPLOY_REQUIRES_GREEN --body true",
        ],
        produces:
          "A push to main no longer builds production; the workflow deploys each commit once its CI on main is green, newest first, so a red commit never runs its migration. Production lags main by one CI run. It stops push-triggered builds; it is not an access control against anyone holding a Vercel token.",
        store:
          "GitHub repo Settings -> Environments -> production-deploy -> Environment secrets -> VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID, with a deployment branch rule allowing main only and no required reviewer (a green main is the approval). The switch: GitHub repo Settings -> Secrets and variables -> Actions -> Variables -> DEPLOY_REQUIRES_GREEN, and Vercel project -> Settings -> Environment Variables -> DEPLOY_REQUIRES_GREEN (Production).",
        verify: [
          "gh api repos/AaronBuxbaum/diveday/environments/production-deploy --jq .deployment_branch_policy shows custom_branch_policies true, and gh api repos/AaronBuxbaum/diveday/environments/production-deploy/deployment-branch-policies --jq '[.branch_policies[].name]' prints [\"main\"] and nothing else. Without that rule the token is open to a dispatch from any branch.",
          "Actions -> Deploy gate -> Run workflow with the newest green commit on main: Vercel shows a production deployment of that sha. The next push to main shows a CANCELED deployment whose log names the gate, then a deployment from the workflow once its CI is green.",
        ],
        note: "To turn it off, remove the Vercel variable first, then the GitHub one; the other order leaves a window in which nothing deploys. docs/engineering/deploy-and-migrations-runbook.md, 'The deploy gate', has the mechanism.",
      },
      {
        id: "cost-explorer-enabled",
        title: "Enable Cost Explorer",
        category: "Prerequisites",
        when: "once per account",
        why: "The Cost Anomaly Detection monitor (infra-stack.ts S7) depends on Cost Explorer, which is a one-time console opt-in with no API, and produces no findings until it has accumulated spend history. The AWS::Budgets::Budget alongside it needs nothing.",
        run: ["Billing and Cost Management console -> Cost Explorer -> enable."],
        verify: ["aws ce get-anomaly-monitors --query 'AnomalyMonitors[].MonitorName'"],
      },
      {
        id: "provider-spend-caps",
        title: "Set a spend cap or usage alert in the Vercel, Neon, and Sentry consoles",
        category: "Prerequisites",
        when: "once per provider account, and again after changing plan",
        why: "AWS Budgets (infra-stack.ts S7) can only see the AWS bill, which is the smallest one DiveDay pays. Vercel, Neon, and Sentry each bill on their own console with their own limits, and none of them exposes an API for setting one. The in-app monitor (src/app/api/cron/usage) polls usage and emails; it deliberately cannot stop spending, so the vendor-side cap is the only hard stop that exists.",
        run: [
          "Vercel -> Settings -> Billing -> Spend Management: set an amount and an email notification.",
          "Neon -> Organization -> Billing: set the plan's usage alert, and confirm whether exceeding it suspends compute or bills overage on your plan.",
          "Sentry -> Settings -> Subscription -> Usage: set a spend cap and per-category quota alerts.",
        ],
        produces:
          "A vendor-side notification that arrives even when the in-app monitor is not running, and, where the provider offers one, an actual ceiling.",
        note: "Neon is the one whose overflow can take DiveDay down rather than cost money: on the free plan an exhausted compute allowance suspends the endpoint. Record which behaviour your plan has in docs/engineering/cost-guardrails-runbook.md.",
      },
      {
        id: "stripe-billing-setup",
        title: "Turn on DiveDay's own subscription billing in Stripe",
        category: "Credentials",
        when: "once, after the entity that bills shops exists (H-20260724-corporate-footing-diveday-operate), and again in test mode for a staging deploy",
        why: "The product, the price, the webhook endpoint, the Customer Portal and Stripe's invoice emails are settings on DiveDay's own Stripe account, and the merchant they name is a legal entity this repository cannot create. Until all three BILLING_STRIPE_* values are set, Settings > Billing says billing is not turned on and nothing is charged (ADR 20261007-subscription-billing).",
        run: [
          "Stripe (DiveDay's own account, not a connected one) -> Product catalog -> Add product 'DiveDay', one recurring price: USD 99.00 per month, per unit. Copy the price_... id.",
          "Developers -> API keys -> Create restricted key 'diveday-billing' with write on Customers, Checkout Sessions and Customer portal; nothing else. Copy the rk_live_... value.",
          "Developers -> Webhooks -> Add endpoint https://dive.day/api/webhooks/billing listening on Your account (not Connected accounts) for checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted and invoice.paid. Copy the whsec_... signing secret.",
          "Settings -> Billing -> Customer portal: allow updating the payment method, show invoice history, allow cancelling at the end of the billing period, and set the business name, terms and privacy links to the H-20260724-corporate-footing-diveday-operate entity's.",
          "Settings -> Billing -> Customer emails: send finalized invoices and successful payment receipts, and email about failed payments.",
          "pnpm env:manual, then fill BILLING_STRIPE_SECRET_KEY, BILLING_STRIPE_WEBHOOK_SECRET and BILLING_STRIPE_PRICE_ID and redeploy.",
        ],
        store:
          "1Password, then .env.manual as BILLING_STRIPE_SECRET_KEY, BILLING_STRIPE_WEBHOOK_SECRET and BILLING_STRIPE_PRICE_ID, which reach Vercel Production through the generated .env.vercel.",
        verify: [
          "Settings > Billing as an owner of a non-demo shop shows 'Add a card' rather than 'Billing isn't turned on yet'.",
          "Stripe -> Webhooks -> the endpoint -> Send test event customer.subscription.updated answers 200 (the event is logged as customer_not_found, which is right for a test customer).",
        ],
        onFailure:
          "A 503 from the endpoint means one of the three values is missing or malformed in the running app (a price id must start price_, the key sk_ or rk_, the secret whsec_). A 400 means the signing secret belongs to a different endpoint; Connect's STRIPE_WEBHOOK_SECRET is not this one.",
        note: "Keep these keys apart from STRIPE_SECRET_KEY/STRIPE_WEBHOOK_SECRET even when both live on the same Stripe account: one moves divers' money to shops through Connect, the other bills shops for DiveDay, and a restricted billing key cannot reach a connected account. Stripe Tax is not turned on here; the CPA question in docs/product/stakeholders/finance-and-tax.md decides whether it should be. A free term granted to a founding shop is set with pnpm billing:free-term <shop-slug> <last-free-day>, not in Stripe.",
      },
      {
        id: "credentials-to-vercel",
        title: "Put the app's AWS credentials into Vercel",
        category: "Credentials",
        when: "after the first deploy, and after rotating any of them",
        why: "Vercel runs the app; CDK runs the infrastructure. Neither deploy pipeline can write to the other, so a local CLI authenticated to both is the narrow hand-off point. The target file excludes workstation and CI credentials before Vercel sees it.",
        run: [
          "node scripts/import-vercel-env.mjs .env.vercel production",
          "pnpm dlx vercel@62.5.0 --prod --archive=tgz",
        ],
        store:
          ".env.vercel (gitignored) is the full Vercel target file, generated from the completed .env.local. The importer supplies every nonblank entry to Vercel Production; it deliberately excludes APP_SECRET_SEED and every REG_SUIT_* value. The generic deployer credential is not a dotenv value at all.",
        note: "Never place the excluded generic AWS credentials in Vercel. They are the cdk-deployer key, which can assume the CDK bootstrap roles and is therefore administrator-equivalent on this account.",
        verify: [
          "curl -s -o /dev/null -w '%{http_code}\\n' -X POST <webhookHost>/api/webhooks/ses -d '{}'",
          "Anything but 503. A 503 means SES_SNS_TOPIC_ARN is still unset in the running deployment.",
        ],
      },
      {
        id: "credentials-to-github-actions",
        title: "Configure reg-suit for GitHub Actions",
        category: "Credentials",
        when: "after the first deploy, and after replacing the GitHub OIDC role",
        why: "CI compares visual baselines against the visual-regression bucket (infra-stack.ts S1). GitHub is a third platform, and its secrets are write-only through an API this stack has no credential for.",
        run: [
          "gh secret set REG_SUIT_S3_BUCKET_NAME --body <S3BucketName output>",
          "gh variable set AWS_REG_SUIT_ROLE_ARN --body <GitHubActionsRegSuitRoleArn output>",
        ],
        store:
          "GitHub repository Actions secrets: REG_SUIT_S3_BUCKET_NAME. Actions variables: AWS_REG_SUIT_ROLE_ARN. CI uses GitHub OIDC to assume the stack role; do not add REG_SUIT_AWS_REGION, REG_SUIT_AWS_ACCESS_KEY_ID or REG_SUIT_AWS_SECRET_ACCESS_KEY as GitHub secrets.",
        verify: ["Push a branch and confirm the visual job uploads a report rather than skipping."],
      },
      {
        id: "credentials-off-dotenv",
        title: "Place the credentials that are not .env values",
        category: "Credentials",
        when: "after the first deploy, and after rotating them",
        why: "An AWS CLI profile is an INI file on a workstation and Claude Code's cloud environment is another vendor's settings page. Both are outside anything CloudFormation addresses.",
        run: [
          "Read the secret and scroll to the 'Not .env values' section; each block names its destination.",
        ],
        store:
          "diveday-backup-uploader -> Vercel Production as the four PLATFORM_BACKUP_* values, read by the weekly /api/cron/platform-backup route (it left the 'Not .env values' section on 2026-08-12, when the runner landed).",
      },
      {
        id: "neon-dump-provisioning-credentials",
        title: "Make the Neon API credentials available to backup setup",
        category: "Credentials",
        when: "once before the first backup setup run, and again after rotating the Neon API key or project",
        why: "GitHub environment secrets are scoped to one environment. The existing NEON_API_KEY and NEON_PROJECT_ID are on restore-drill, so the Backup setup workflow needs its own environment copy to provision the direct dump connection.",
        run: [
          "In GitHub Settings -> Environments -> infra-deploy, add the existing NEON_API_KEY value as an environment secret and the existing NEON_PROJECT_ID value as an environment variable.",
        ],
        produces:
          "The approved Backup setup workflow can retrieve Neon's direct connection URI, store it in Secrets Manager, and start the first dump when that secret is still unset.",
        store:
          "GitHub repository AaronBuxbaum/diveday -> Environments -> infra-deploy -> environment secret NEON_API_KEY and environment variable NEON_PROJECT_ID. Keep the existing restore-drill values in that environment too.",
        verify: [
          "GitHub Settings -> Environments -> infra-deploy -> confirm NEON_API_KEY is listed under environment secrets and NEON_PROJECT_ID under environment variables, without revealing either value.",
        ],
        note: "GitHub cannot reveal an already-saved secret. Use the original API key source; if that is unavailable, create a replacement Neon API key and update both environments. The connection URI itself is never stored in GitHub.",
      },
      {
        id: "usage-guardrail-tokens",
        title: "Mint the Vercel and Neon usage read tokens",
        category: "Credentials",
        when: "once, before the usage monitor can measure anything, and again after rotating either",
        why: "Both are another vendor's account credentials -- this stack has no identity on either platform and no API that could mint one. Nothing else in DiveDay needs them, so they exist only for the daily usage poll.",
        run: [
          "Vercel -> Account Settings -> Tokens -> Create: scope it to the team that holds the billing account, read access only.",
          "Neon -> Organization -> API keys -> Create: an organization key, not a personal one, so the consumption endpoint can report every project.",
        ],
        produces:
          "The four values GET /api/cron/usage needs in order to report a number instead of not_configured.",
        store:
          "USAGE_VERCEL_TOKEN and USAGE_VERCEL_TEAM_ID (team_...), USAGE_NEON_API_KEY and USAGE_NEON_ORG_ID (org-...), in .env.manual for a local run and in Vercel Production for the deployment. .env.manual is the one configuration file a human edits; .env.local is generated over on every deploy. Each pair is all-or-nothing: a token with no id reads as not configured.",
        note: "Absent is a supported state and the monitor says so out loud -- the affected ceiling reports not_configured, which is deliberately never rendered as ok. The USAGE_ prefix is not cosmetic: VERCEL_ is the namespace Vercel injects its own system variables into.",
      },
      {
        id: "verify-usage-guardrails",
        title: "Confirm the usage monitor reports numbers and reaches a real inbox",
        category: "Verification",
        when: "after minting the tokens, and after changing OPS_ALERT_EMAIL",
        why: "Every failure mode of this monitor is silent by construction. A wrong token, a revoked scope, a renamed provider field, or an unreachable alert mailbox all leave a cron that runs green and reports nothing, which is indistinguishable from a month with no cost problem.",
        run: [
          "curl -s -H \"Authorization: Bearer $CRON_SECRET\" <webhookHost>/api/cron/usage | jq '.evaluations[] | {ceilingId, level, value}'",
          "Compare the vercel_spend and neon_* figures against the two consoles once, by eye.",
        ],
        verify: [
          "Every polled ceiling reports ok/warn/over with a number. A level of not_configured means the token pair is missing; unavailable means it is present and the read failed.",
        ],
        onFailure:
          "unavailable carries a reason code (unauthorized, forbidden, no_charge_rows, metric_absent, unrecognised_shape) -- read it from the response or from cron_usage.scan_complete in the log drain, then see docs/engineering/cost-guardrails-runbook.md. Do not treat a quiet monitor as a healthy one.",
      },
      {
        id: "confirm-stray-keys-retired",
        title: "Confirm the surplus access keys were revoked",
        category: "Verification",
        when: "after the first deploy, and after any deploy that adds an IAM identity",
        why: "The stack revokes them itself (infra-stack.ts S14), but this is the one automation whose failure is invisible until it matters. IAM allows two access keys per user, hard and not adjustable; the keys minted by hand before this stack existed are not CloudFormation's to delete. If any survive, the identity is at the ceiling and the NEXT rotation fails with LimitExceeded -- on the day someone is rotating because something leaked.",
        run: [
          "Read the RetiredAccessKeys stack output: the keys this deploy revoked, or 'none'.",
          'for u in reg-suit-bot cdk-deployer diveday-ses-sender diveday-sns-sms-sender diveday-backup-uploader diveday-media-uploader diveday-places-lookup diveday-cloudwatch-shipper; do echo "== $u"; aws iam list-access-keys --user-name "$u" --query \'AccessKeyMetadata[].AccessKeyId\' --output text; done',
        ],
        verify: ["Every identity lists exactly one access key."],
        onFailure:
          "A user with two means the pruner did not run or could not reach it -- check the diveday-access-key-pruner log group. Deleting the older key by hand is safe and restores the invariant: aws iam delete-access-key --user-name <user> --access-key-id <older-id>",
        note: "It never touches a user holding fewer than two keys, so it cannot leave an identity with none, and it keeps the newest -- which is always the one CloudFormation just created.",
      },
      {
        id: "rotate-credentials",
        title: "Rotate every credential",
        category: "Credentials",
        when: "on suspected exposure, on operator change, or on a schedule you choose",
        why: "Rotation itself is a deploy -- CloudFormation replaces each key when Serial increases. What stays manual is re-placing the new values everywhere the old ones went, because those destinations are the four platforms above.",
        run: ["pnpm infra:deploy DiveDay --parameters CredentialSerial=<previous + 1>"],
        store:
          "The same four destinations as the placement steps above: .env.local, Vercel's environment variables, GitHub Actions repository secrets, and the off-dotenv homes. All eight keys rotate together, so all four need re-doing.",
        verify: [
          "aws iam list-access-keys --user-name diveday-ses-sender -- one key, created just now.",
          'aws cloudformation describe-stacks --stack-name diveday-infra --query "Stacks[0].Parameters" -- CredentialSerial is the value you passed.',
        ],
        note: "The serial is a CloudFormation parameter rather than a --context value, so a later deploy that omits it keeps the deployed value instead of rotating everything back to 1 (cdk deploy defaults --previous-parameters to true). It may only ever increase. Nothing warns you that a stale copy of an old key is still in use somewhere. Name DiveDay in the command: an unqualified --parameters is applied to every stack in the deploy, and the email stack declares none -- scripts/infra-deploy.mjs refuses that rather than half-rotating.",
      },
      {
        id: "ses-dkim-dns",
        title: "Add the SES DKIM records",
        category: "DNS",
        when: "once per sending domain, and again whenever SES_REGION changes",
        why: "Authoritative DNS for dive.day is Vercel, not Route53 -- this stack has no hosted zone to write into. Adding one would mean replicating the live mail records and replacing Vercel's apex ALIAS with anycast A records Vercel owns and rotates.",
        run: [
          "For each name/value pair in SesDkimRecords: pnpm dlx vercel@62.5.0 dns add dive.day <name-without-.dive.day> CNAME <value>.",
        ],
        store:
          "Vercel DNS for dive.day. The CLI creates the three CNAME records on the SES identity subdomain.",
        verify: [
          `aws sesv2 get-email-identity --region ${SES_REGION} --email-identity <sesEmailDomain> --query DkimAttributes.Status  # SUCCESS`,
        ],
        note: "The tokens are per region. Moving the identity to another region mints three new ones, so this is redone -- and the previous region's three CNAMEs deleted -- on every move.",
      },
      {
        id: "ses-mail-from-dns",
        title: "Add the SES custom MAIL FROM records",
        category: "DNS",
        when: "once per sending domain, and again whenever SES_REGION changes",
        why: "Same reason as the DKIM records: the zone is at Vercel.",
        run: [
          "pnpm dlx vercel@62.5.0 dns rm <the existing mail.ses MX, if one names another region>",
          `pnpm dlx vercel@62.5.0 dns add dive.day mail.ses MX feedback-smtp.${SES_REGION}.amazonses.com 10`,
          "pnpm dlx vercel@62.5.0 dns add dive.day mail.ses TXT 'v=spf1 include:amazonses.com ~all'",
        ],
        store:
          "Vercel -> dive.day -> DNS, on the MAIL FROM subdomain. Exactly one MX record -- SES fails the setup outright if the subdomain has several, which is why a region move is a delete-then-add rather than an add.",
        verify: [
          `aws sesv2 get-email-identity --region ${SES_REGION} --email-identity <sesEmailDomain> --query MailFromAttributes.MailFromDomainStatus  # SUCCESS`,
        ],
        note: "The MX names the SES region. One naming a region the identity no longer lives in does not fail loudly: mail keeps sending on the shared amazonses.com envelope, with SPF aligned to Amazon rather than to us, and only DMARC reporting says so. The post-deploy wizard will not do the delete for you -- it finds a rival MX, names it, and skips its own add rather than leaving the subdomain with two.",
      },
      {
        id: "dmarc-dns",
        title: "Publish DMARC for the sending subdomain",
        category: "DNS",
        when: "once, alongside the DKIM and MAIL FROM records, and re-read whenever a second sender starts using ses.dive.day",
        why: "No provider hands you this one, which is why it is the SES record most likely to be missing. It is also the record that counts: DMARC reads the From domain's own policy and only walks up to the organizational domain when there isn't one, so ses.dive.day's record -- not dive.day's -- is what every booking confirmation is judged by. dive.day's _dmarc is a CNAME to the mail provider's shared record (p=reject, with the provider's own ruf) and is not ours to edit.",
        run: [
          "Set dmarcReportEmail in cdk.json to the mailbox that will read the reports, then run pnpm infra:deploy -- the post-deploy wizard publishes this record and leaves an existing one alone.",
          "By hand instead: pnpm dlx vercel@62.5.0 dns add dive.day _dmarc.ses TXT 'v=DMARC1; p=none; rua=mailto:aaron@dive.day'",
        ],
        store:
          "Vercel -> dive.day -> DNS, on the _dmarc.ses subname. Any dive.day mailbox a person actually reads will do as the rua address; a reporting address in the same organizational domain as the reported domain needs no authorization record at the destination, which an external one would.",
        verify: [
          "dig +short TXT _dmarc.ses.dive.day  # v=DMARC1; p=none; rua=mailto:<the address you published>",
        ],
        onFailure:
          "No answer, or an answer with no rua=, means SES mail is being judged at p=none and reporting nothing, so the path off p=none is closed: nobody can tell whether the two senders are aligned. Publish or repair the record before reading anything into a delivery problem on this identity.",
        note: "The wizard adds it only when nothing is published at that name, whatever the published value says: two v=DMARC1 records at one name make receivers treat the domain as having no policy at all, so an add beside an existing record switches DMARC off in silence. It stays at p=none deliberately. That is what stops SES mail inheriting dive.day's p=reject before alignment is proven, so the record is doing real work even while permissive. Move it to quarantine and then reject only once aggregate reports show both senders aligned -- docs/engineering/ses-email-runbook.md, 'SPF, DKIM, DMARC'. ruf is not a substitute: failure reports carry message content and most receivers suppress them entirely.",
      },
      {
        id: "ses-inbound-mx-dns",
        title: "Add the inbound mail MX record",
        category: "DNS",
        when: "once per sending domain, after the first deploy that created the diveday-inbound rule set",
        why: "Same reason as the DKIM records: the zone is at Vercel. Without the MX record a diver's reply to reply+<token>@inbound.ses.dive.day bounces at their own mail server before SES ever sees it.",
        run: [
          "pnpm dlx vercel@62.5.0 dns add dive.day inbound.ses MX inbound-smtp.<region>.amazonses.com 10",
        ],
        store:
          "Vercel -> dive.day -> DNS, on the inbound subdomain (the SesInboundMxRecord output spells it out for the deployed region).",
        verify: ["dig +short MX inbound.ses.dive.day  # 10 inbound-smtp.<region>.amazonses.com."],
      },
      {
        id: "media-domain-name",
        title: "Serve media from a domain DiveDay owns",
        category: "DNS",
        when: "once, and again only if the media domain itself changes. Optional: the distribution works without it",
        why: "Two halves the stack cannot do. A CloudFront alias needs an ACM certificate covering it, and a certificate for CloudFront must be in us-east-1 whatever region the stack is in -- so it is imported by ARN rather than created here, which keeps the stack free to move. And validating it means a DNS record in a zone at Vercel, which no stack here can write; a CDK-created certificate would leave CloudFormation sitting on the deploy for hours waiting for a human to paste it. The CNAME pointing the name at the distribution is the same Vercel-zone problem as the SES records above.",
        run: [
          "aws acm request-certificate --region us-east-1 --domain-name media.dive.day --validation-method DNS --query CertificateArn  # the region is not a typo and is not PRIMARY_REGION",
          "aws acm describe-certificate --region us-east-1 --certificate-arn <arn> --query 'Certificate.DomainValidationOptions[0].ResourceRecord'",
          "pnpm dlx vercel@62.5.0 dns add dive.day <the _acme name, without .dive.day> CNAME <the value>",
          "pnpm dlx vercel@62.5.0 dns add dive.day media CNAME <MediaDistributionDomain from the stack outputs>",
          "Set mediaDomainName and mediaCertificateArn in cdk.json, in a pull request, then pnpm infra:deploy.",
        ],
        produces:
          "MEDIA_PUBLIC_URL_BASE becomes https://media.dive.day instead of the d111111abcdef8.cloudfront.net domain, so every media URL written from then on survives the distribution being replaced -- which the ones written before it will not, because they are stored absolute.",
        store:
          "cdk.json, both values, committed. Same reasoning as cloudfrontVerified: a --context flag on one person's command line makes a workflow deploy and a laptop deploy disagree about what is deployed.",
        verify: [
          "aws acm describe-certificate --region us-east-1 --certificate-arn <arn> --query Certificate.Status  # ISSUED, before deploying",
          "dig +short media.dive.day  # the distribution domain, then A records",
          "curl -sI https://media.dive.day/shop-logos/  # a TLS handshake that completes; the 403 or 404 underneath it is fine",
        ],
        onFailure:
          "CloudFormation refusing the alias with InvalidViewerCertificate means the certificate is not ISSUED, is not in us-east-1, or does not cover the name -- check all three before re-deploying. A CNAMEAlreadyExists means the name is claimed by another distribution in any AWS account, including one of yours.",
        note: "Do the DNS CNAME *before* the deploy, not after. The deploy is what flips MEDIA_PUBLIC_URL_BASE to the new name, and a name that does not resolve yet means every photo 404s in the window between. Pre-pilot, the reverse ordering costs a redeploy rather than an incident, but there is no reason to take it. Rows written before this ran keep their cloudfront.net URLs and keep working, but stop being recognised as our own storage by src/lib/platform/storage/blob-host.ts, which gates deletion and the ingest allowlist -- which is fine on a pre-pilot database and is exactly the breakage this action exists to stop happening again later.",
      },
      {
        id: "ses-inbound-rule-set-active",
        title: "Activate the inbound receipt rule set",
        category: "AWS account",
        when: "once per region, after the first deploy that created it",
        why: "SES allows one active receipt rule set per region and activation is a region-wide switch with no CloudFormation resource behind it. A stack that flipped it on every deploy would silently deactivate whatever else the account receives mail with, so the stack creates the diveday-inbound set and leaves the switch to a person.",
        run: [
          `aws ses set-active-receipt-rule-set --region ${SES_REGION} --rule-set-name diveday-inbound`,
        ],
        produces:
          "Mail to reply+<token>@inbound.ses.dive.day stored in the inbound bucket and announced on the SesInboundMailTopicArn topic, which is subscribed to /api/webhooks/email-inbound.",
        verify: [
          `aws ses describe-active-receipt-rule-set --region ${SES_REGION} --query Metadata.Name  # diveday-inbound`,
          "Reply to any DiveDay email from a diver's address and open that diver's record: the reply is on it within a minute.",
        ],
        onFailure:
          "aws sns list-subscriptions-by-topic --topic-arn <SesInboundMailTopicArn>: PendingConfirmation means the webhook answered non-2xx (EMAIL_INBOUND_SNS_TOPIC_ARN or EMAIL_INBOUND_S3_BUCKET unset in the deployment); see docs/engineering/ses-email-runbook.md, 'Mail divers send back'.",
        note: "Receiving is region-scoped like the sandbox: the rule set, the identity and the bucket must all be in the region the MX record points at.",
      },
      {
        id: "ses-production-access",
        title: "Request SES production access",
        category: "AWS account",
        when: `once per region -- currently ${SES_REGION}, before sending to anyone who has not verified their address`,
        why: "A human-reviewed AWS Support case. There is no API, and the sandbox is per region: each region is its own request, judged on its own text. The history of every case filed so far is in docs/engineering/ses-email-runbook.md (ADR 20260924-one-region-in-us-east-1).",
        run: [
          "Read docs/engineering/ses-email-runbook.md, 'Production access: the request', and paste its case text.",
          `SES console, switched to ${SES_REGION} -> Account dashboard -> Request production access (Transactional, https://dive.day), then answer the reviewer's follow-up in the same case.`,
        ],
        produces:
          "Sending to arbitrary recipients. Until then SES is in the sandbox: pre-verified addresses and the mailbox simulator only.",
        verify: [`aws sesv2 get-account --region ${SES_REGION} --query ProductionAccessEnabled`],
        onFailure:
          "A denial with no reason is the norm, not the end: reply on the same case with the runbook's follow-up answers, and if it is closed, open a new case that names the closed case id. A second region is its own sandbox and its own request.",
        note: "Everything the reviewer asks for is already in the stack: DKIM and a custom MAIL FROM on the identity, bounce and complaint events to /api/webhooks/ses, account-level suppression on the configuration set, one-click unsubscribe headers, Reply-To and a postal footer from the shop record, and the two reputation alarms in the email stack. The case text lists them; do not paraphrase it shorter.",
      },
      {
        id: "sns-sms-account-limits",
        title: "Leave the SMS sandbox, register a toll-free number and set its HELP/STOP replies",
        category: "AWS account",
        when: "once per region, before sending SMS to a diver -- start it early, the vetting is measured in weeks",
        why: "All of it is account-and-region SMS state. The sandbox exit and any spend limit above $1 are Support cases; a US toll-free number is a vetted registration with the carriers that takes weeks, not days. Toll-free rather than 10DLC because one DiveDay number sends for every shop (ADR 20261007-sms-stop-and-help). The keyword replies and the two-way setting live on the number, which the stack does not own, so they are set here; the stack supplies the topic and the role they name. The SetSMSAttributes custom resource (infra-stack.ts S10) deliberately touches none of it. The spend limit and the US-only country rules are not here: the stack sets them (smsMonthlySpendLimitUsd and smsAllowedCountries in S10) and alarms at 80% of the limit, but it can only set a limit up to what the sandbox-exit case granted, so ask for the quota you need in that case. Moving the estate to another region means doing all of it again there (docs/engineering/region-migration.md).",
        run: [
          "AWS End User Messaging SMS console -> Account settings -> Request production access (a Support case); ask for the spend limit in the same case.",
          "AWS End User Messaging SMS console -> Phone numbers -> Request originator: United States, Toll-free, SMS, Transactional; then submit its toll-free registration with the answers in docs/engineering/sms-delivery-receipts-runbook.md, 'Registering the number'.",
          `aws pinpoint-sms-voice-v2 put-keyword --origination-identity <phone-number-id> --keyword HELP --keyword-action AUTOMATIC_RESPONSE --keyword-message "DiveDay texts about your dive bookings. For help with a booking, contact the dive shop that sent it. Reply STOP to opt out. Msg & data rates may apply."`,
          `aws pinpoint-sms-voice-v2 put-keyword --origination-identity <phone-number-id> --keyword STOP --keyword-action OPT_OUT --keyword-message "You won't get more texts from DiveDay. Reply START to opt back in."`,
          "aws pinpoint-sms-voice-v2 update-phone-number --phone-number-id <phone-number-id> --two-way-enabled --two-way-channel-arn <SmsDeliveryReceiptsTopicArn> --two-way-channel-role <SmsTwoWayRoleArn> --no-self-managed-opt-outs-enabled",
        ],
        verify: [
          "aws pinpoint-sms-voice-v2 describe-account-attributes --region us-east-1 -- the account is out of the sandbox; describe-spend-limits shows the text limit the stack set.",
          "aws pinpoint-sms-voice-v2 describe-keywords --origination-identity <phone-number-id> -- HELP and STOP carry the messages above.",
          "Text STOP to the number from your own phone: the STOP reply arrives, and an sms_webhook.reply_applied line is logged.",
        ],
        note: "Skipping this does not fail anything visibly: the pipeline reads healthy end to end while sends are capped or dropped, and without the two-way setting a STOP is still honored by AWS but the app never hears of it.",
      },
      {
        id: "backup-bucket-readoption",
        title: "Re-adopt the retained backup and audit buckets",
        category: "AWS account",
        when: "only after a cdk destroy, and only if you then redeploy",
        why: "Both backup buckets (infra-stack.ts S11 -- the export bundles' and the database dumps') carry RemovalPolicy.RETAIN so production backups survive a destroyed stack, and so does the audit trail's bucket (S23) so the record of the destroy survives it. CloudFormation then tries to create buckets whose names are already taken and the deploy fails.",
        run: [
          "Import the existing buckets into the stack, or deploy with --context backupBucketName=<a new name> --context dumpBucketName=<a new name> --context auditTrailBucketName=<a new name>.",
        ],
        produces:
          "A deploy that gets past the BucketAlreadyOwnedByYou failure without losing the bundles or the dumps.",
        verify: [
          "aws s3 ls s3://diveday-backups/exports/ -- the existing bundles are still listed.",
          "aws s3 ls s3://diveday-database-dumps/dumps/ -- the existing dumps are still listed.",
        ],
        note: "Deleting a bucket to make a deploy go green deletes production backups. That is the trade RETAIN exists to force; do not take it by reflex. The dump bucket is the one that can restore a login, so it is the worse of the two to lose.",
      },
      {
        id: "region-move-teardown",
        title: "Empty and delete the old region's global-named resources",
        category: "AWS account",
        when: "only when PRIMARY_REGION changes, before the first deploy into the new one",
        why: "S3 bucket names and IAM user names are global. A stack in the new region asks CloudFormation to create diveday-media, diveday-backups, diveday-database-dumps, diveday-vrt, diveday-inbound-mail, diveday-audit-trail and six IAM users that the old region's stack still owns, and every one of them fails -- BucketAlreadyOwnedByYou and EntityAlreadyExists -- part-way through a deploy. Deleting the old stack is not enough on its own: several of those buckets carry RemovalPolicy.RETAIN, so CloudFormation deliberately leaves them behind for a human to decide about.",
        run: [
          "Read docs/engineering/region-migration.md first: it is the ordered version of this, and it is the document that says which buckets hold something worth keeping.",
          "aws cloudformation delete-stack --stack-name diveday-infra --region <old region>, and wait for it.",
          "For each retained bucket: aws s3 rm s3://<bucket> --recursive --region <old region> && aws s3api delete-bucket --bucket <bucket> --region <old region>.",
        ],
        produces:
          "A new region that can create the estate under the names the app and its documents already use.",
        verify: [
          "aws s3api head-bucket --bucket diveday-media -- a 404 means the name is free.",
          "aws iam get-user --user-name diveday-ses-sender -- NoSuchEntity means the name is free.",
        ],
        note: "This is destructive and it is meant to be: it is the step that makes a region move a teardown rather than a cutover. It is cheap only while the estate is pre-pilot (H-20260815-no-legacy). Once a shop has photos in diveday-media or a bundle in diveday-backups, this step is a data migration and this action is the wrong instruction.",
      },
      {
        id: "root-access-key-removal",
        title: "Delete the root user's access keys",
        category: "AWS account",
        when: "once per account, and again if AWS Trusted Advisor's Root User Access Key check turns red",
        why: "Only the root user can delete its own access keys, and this stack must never hold a root credential (see the cdk-bootstrap note). A root key is a password to the whole account with no MFA in front of it; nothing in DiveDay uses one.",
        run: [
          "Sign in to the AWS console as the root user (email and password, then MFA).",
          "Account menu > Security credentials > Access keys: Deactivate each key, then Delete it.",
        ],
        verify: [
          "aws iam get-account-summary --query SummaryMap.AccountAccessKeysPresent -- 0 means no root key exists.",
        ],
        onFailure:
          "If something breaks after deactivating, that thing was using root: give it its own IAM identity before deleting the key, rather than reactivating it.",
      },
      {
        id: "verify-webhook-subscriptions",
        title: "Confirm both SNS webhook subscriptions",
        category: "Verification",
        when: "after every deploy that created or replaced a subscription",
        why: "An HTTPS subscription is only real once the endpoint answers SNS's handshake, and both routes answer 503 until their topic ARN is in the app's environment. On a fresh environment the stack therefore creates a subscription the app cannot yet confirm, and SNS deletes it after roughly three days. Nothing else detects this: every hop either side reads healthy while no event ever arrives.",
        run: [
          `aws sns list-subscriptions-by-topic --region ${SES_REGION} --topic-arn <SesEventNotificationsTopicArn>`,
          "aws sns list-subscriptions-by-topic --topic-arn <SmsDeliveryReceiptsTopicArn>",
        ],

        verify: ['Both list a real SubscriptionArn, not "PendingConfirmation".'],
        onFailure:
          '"PendingConfirmation" means the endpoint answered non-2xx -- SES_SNS_TOPIC_ARN or SMS_SNS_TOPIC_ARN is missing from the running app. Set it, redeploy the app, then `aws sns unsubscribe --subscription-arn <pending>` and redeploy this stack to re-issue the handshake. Redeploying this stack alone will not fix it: CloudFormation still believes the subscription exists.',
      },
      {
        id: "confirm-observability-alarms",
        title: "Confirm the observability alarm subscription email",
        category: "AWS account",
        when: "three times per alert address -- once per alarm topic -- and again if the address changes",
        why: "An SNS email subscription is not live until a human clicks the link AWS mails to that address. There is no API for it -- by design, since otherwise anyone could subscribe anyone. Until it is clicked every log-signal alarm (infra-stack.ts S13), both SES reputation alarms (infra/lib/email-stack.ts) and both uptime alarms (infra/lib/global-stack.ts) transition correctly and notify nobody, which is the failure mode the alarms exist to prevent.",
        run: [
          "Open all three 'AWS Notification - Subscription Confirmation' mails sent to the alert address and click Confirm subscription in each.",
          "aws sns list-subscriptions-by-topic --topic-arn <ObservabilityAlarmTopicArn>",
          `aws sns list-subscriptions-by-topic --region ${SES_REGION} --topic-arn <SesAlarmTopicArn>`,
          `aws sns list-subscriptions-by-topic --region ${ROUTE53_METRICS_REGION} --topic-arn <UptimeAlarmTopicArn>`,
        ],
        verify: ['All three list a real SubscriptionArn, not "PendingConfirmation".'],
        onFailure:
          "The confirmation link expires after three days. Re-issue it with `aws sns subscribe --topic-arn <ObservabilityAlarmTopicArn> --protocol email --notification-endpoint <address>`, which mails a fresh one without touching the stack.",
        note: `The alert address is alerts@dive.day unless the stack was deployed with --context alertEmail=...; the CostAlertEmail output names the resolved one. Three topics rather than one because a CloudWatch alarm can only notify an SNS topic in its own region: the SES reputation alarms read AWS/SES metrics published in ${SES_REGION}, and the uptime alarms read AWS/Route53 metrics, which exist in ${ROUTE53_METRICS_REGION} and nowhere else (ADR 20260910-one-region-in-us-east-2).`,
      },
      {
        id: "verify-sms-delivery-status",
        title: "Confirm SMS delivery-status logging applied",
        category: "Verification",
        when: "after the first deploy, and after changing the delivery-status role",
        why: "infra-stack.ts S10 sets this through an AwsCustomResource because SetSMSAttributes is account-level state with no CloudFormation resource. A custom resource that succeeded is not the same as an attribute that took.",
        run: [
          "aws sns get-sms-attributes --attributes DeliveryStatusIAMRole,DeliveryStatusSuccessSamplingRate",
        ],
        verify: ["The diveday-sns-sms-delivery-status role ARN, and a sampling rate of 100."],
      },
    ];
    this.manualActions = availableManualActions.filter(({ id }) =>
      new Set([
        "aws-cli-admin-profile",
        "cdk-bootstrap",
        // The one entry here whose absence fails the deploy outright rather
        // than quietly capping a feature: CloudFront refuses CreateDistribution
        // on an unverified account, so S11b's MediaDistribution never creates
        // and the stack rolls back. It earns the short list on lead time as
        // much as on class -- the Support case is reviewed by a human over
        // hours to days, so a reader who meets it only after their first failed
        // deploy has already lost that time.
        "cloudfront-account-verification",
        "cost-explorer-enabled",
        // The three non-AWS cost guardrails (ADR
        // 20260806-provider-usage-guardrails). They belong in the short list
        // for the same reason the AWS ones do: no CLI in this repo can mint
        // another vendor's token or set another vendor's spend cap, and the
        // consequence of skipping them is invisible rather than loud.
        "provider-spend-caps",
        "usage-guardrail-tokens",
        "verify-usage-guardrails",
        // Minting a GitHub PAT or a Vercel token is the same class of
        // no-CLI-can-do-this step as usage-guardrail-tokens above -- the CI
        // deploy job's own gh/vercel CLI calls need one of each before the
        // post-deploy wizard can run unattended (ADR 20260811-ci-deploy-full-wizard).
        "ci-github-admin-token",
        "ci-vercel-deploy-token",
        // CI now assumes the reg-suit role with OIDC. Its role ARN is a
        // repository variable, while the bucket name remains a repository
        // secret, so both destinations need a human handoff after deploy.
        "credentials-to-github-actions",
        // Same class a third time, and the only entry on this list that is
        // genuinely optional: `vercel.json` turns automatic preview
        // deployments off for every branch but main, and
        // .github/workflows/preview.yml is the door back in. Skip it and
        // nothing breaks -- production deploys are untouched, a `preview`
        // label simply fails its first step naming the missing secret. It is
        // here rather than in a runbook because a reader who wants a preview
        // and cannot get one has no other place to look, and because minting
        // the token is the same thing no CLI here can do for itself.
        "preview-deploy-token",
        // Same class, and optional until the pilot's first real booking
        // (H-20261021-deploy-gate-from-first): the deploy gate's token, plus the switch it turns on.
        "production-deploy-gate",
        // Same class again: GitHub environment secrets do not cross environment
        // boundaries. Backup setup reuses infra-deploy and needs the Neon API
        // key there to provision the dump connection explicitly.
        "neon-dump-provisioning-credentials",
        "ses-production-access",
        "sns-sms-account-limits",
        // Clicking a link in an email is the whole step, and no CLI can do it
        // (ADR 20260806-cloudwatch-log-shipping). Skipping it leaves every
        // alarm silently notifying nobody.
        "confirm-observability-alarms",
        // Another vendor's console, and the step that names the merchant: no
        // CLI here can create a Stripe product, a portal configuration or the
        // legal entity behind them (ADR 20261007-subscription-billing).
        "stripe-billing-setup",
        "apple-wallet-credentials",
        "google-wallet-credentials",
        // Only the root user can delete its own keys, and nothing in this
        // repo may hold a root credential to do it with. A live root key is
        // the one credential that outranks every guard in this stack
        // (Trusted Advisor, 2026-10-14).
        "root-access-key-removal",
      ]).has(id),
    );

    new cdk.CfnOutput(this, "PostDeployWizard", {
      value:
        "pnpm infra:deploy writes the env files and offers Vercel, GitHub, and SES DNS handoffs interactively. The short manual-actions.md has only account approvals a CLI cannot perform.",
      description: "Post-deploy handoff: run pnpm infra:deploy from a terminal.",
    });

    // 18. GitHub Actions CI: OIDC federation so .github/workflows/infra.yml can
    // run `cdk diff`/`pnpm infra:deploy` from a workflow instead of only a
    // workstation (S5's cdk-deployer is explicitly workstation-only -- see its
    // comment). The deploy job runs the full wrapper, post-deploy wizard
    // included, non-interactively (ADR 20260811-ci-deploy-full-wizard).
    //
    // Two roles, deliberately not one, because "can see what would change" and
    // "can make it happen" are different privileges with different attack
    // surfaces:
    //
    //   - GitHubActionsCdkDiffRole trusts any workflow run in this repo (its sub
    //     condition is a wildcard) and can only create, describe, and discard a
    //     CloudFormation change set -- never execute one. A PR from any branch
    //     can assume it.
    //   - GitHubActionsCdkDeployRole's sub condition names the infra-deploy
    //     GitHub Environment specifically, so GitHub only mints an OIDC token
    //     for it once a required reviewer has approved that job (manual action
    //     "github-actions-cdk-oidc", S17) -- the environment is what turns
    //     "workflow_dispatch was clicked" into "a human clicked Approve", not
    //     anything this role's trust policy alone could enforce.
    //
    // GitHubActionsCdkDiffRole can never read the credentials secret (S16): it
    // carries the same explicit, unscoped Deny as S6's read-only MCP identities,
    // so a change to what AWS::IAM::Role or the OIDC bootstrap roles can reach
    // can never make a `diff` run -- assumable by any branch in this repo --
    // capable of exfiltrating it.
    //
    // GitHubActionsCdkDeployRole is the one exception in this stack (ADR
    // 20260811-ci-deploy-full-wizard): once the required-reviewer approval above
    // has already happened, `pnpm infra:deploy` needs the same secret read a
    // workstation operator's administrator profile performs, to run the
    // post-deploy wizard non-interactively (write .env.local/.env.vercel/
    // .env.github, then answer yes to every wizard prompt). Its Allow is scoped
    // to exactly this secret's ARN -- not `Resource: "*"` -- and a Deny on every
    // *other* secret still applies beneath it, so this role gains nothing beyond
    // the one document it was already trusted, via the environment gate, to
    // finish a deploy with. `cdk deploy`'s actual resource writes run under the
    // bootstrap deploy-role's own permissions (AdministratorAccess by default --
    // see S5's note on --cloudformation-execution-policies), not this role's --
    // the policies here bound only what the *caller* can do directly.
    const githubActionsOidcProvider = new iam.OpenIdConnectProvider(
      this,
      "GitHubActionsOidcProvider",
      {
        url: "https://token.actions.githubusercontent.com",
        clientIds: ["sts.amazonaws.com"],
      },
    );

    // The provider's handler is CDK's own singleton Lambda, which cannot take a
    // `logGroup` prop and would write to an implicit group that never expires.
    // Point it at a managed one (cost-guardrails.test.ts, "AWS trimming").
    const oidcProviderHandler = this.node
      .findChild("Custom::AWSCDKOpenIdConnectProviderCustomResourceProvider")
      .node.findChild("Handler") as cdk.CfnResource;
    const oidcProviderHandlerLogs = new logs.LogGroup(
      this,
      "GitHubActionsOidcProviderHandlerLogs",
      {
        logGroupName: "/aws/lambda/diveday-oidc-provider-handler",
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      },
    );
    oidcProviderHandler.addPropertyOverride("LoggingConfig", {
      LogGroup: oidcProviderHandlerLogs.logGroupName,
    });

    const githubActionsPrincipal = (subCondition: string | string[]) =>
      new iam.FederatedPrincipal(
        githubActionsOidcProvider.openIdConnectProviderArn,
        {
          StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
          StringLike: { "token.actions.githubusercontent.com:sub": subCondition },
        },
        "sts:AssumeRoleWithWebIdentity",
      );

    // Each scoped to the region it actually lives in rather than to a wildcard
    // over the set -- the same three the deployer user reads in S5, from the one
    // helper, so neither list can gain a stack the other does not have.
    const cdkStackArns = cdkStackArnsFor(this.partition, this.account);
    const denyReadingAnySecret = () =>
      new iam.PolicyStatement({
        sid: "NeverReadAnySecretValue",
        effect: iam.Effect.DENY,
        actions: ["secretsmanager:GetSecretValue"],
        resources: ["*"],
      });

    // reg-suit's CI identity (issue #2543), replacing the long-lived
    // `RegSuitUserAccessKey` that ci.yml's visual-report job read from two
    // repository secrets on every pull request. A session token for this role
    // lives for the job's own hour at most and names no secret anywhere.
    //
    // **Trusted from the two shapes of run that publish a snapshot, not `*`**:
    // a pull request's own run and a run on `main` (a push, or a manual dispatch
    // of it). A fork's pull request is never handed an OIDC token. The `main`
    // subject is the ref, so a scheduled run on `main` carries it too: this
    // trust does not exclude schedule runs, the workflow's own triggers do.
    //
    // **And only from main's reviewed publisher (issue #3274).** A pull request
    // writes its own workflow files, so `sub` alone admits any job it adds with
    // `id-token: write`. `job_workflow_ref` names the reusable workflow a job
    // runs, at the ref it was called by: `ci.yml` calls
    // `reg-suit-publish.yml@main`, which GitHub mints as `@refs/heads/main`. A
    // pull request can only reach that by merging into protected `main`; its
    // own jobs carry `ci.yml@refs/pull/N/merge`, and the publisher called at a
    // SHA or another branch carries that SHA or branch. StringEquals, never a
    // pattern. Both repository spellings are listed because GitHub has moved
    // `sub` to `owner@id/repo@id` (GITHUB_REPO_SUB) and may do the same here;
    // each is this repository and nothing else.
    // **Scoped to the visual bucket and to
    // what `reg-suit run` does with it** -- list, read and write objects. No
    // delete (the pruner, section 15, owns expiry and runs with its own role),
    // no ACL (`enableACL` is false in regconfig.json), nothing outside this one
    // bucket, and the same unscoped Deny on reading any secret the diff role
    // carries.
    const regSuitRole = new iam.Role(this, "GitHubActionsRegSuitRole", {
      roleName: "diveday-github-actions-reg-suit",
      assumedBy: new iam.FederatedPrincipal(
        githubActionsOidcProvider.openIdConnectProviderArn,
        {
          StringEquals: {
            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
            "token.actions.githubusercontent.com:job_workflow_ref": [
              `AaronBuxbaum/diveday/${REG_SUIT_PUBLISHER_ON_MAIN}`,
              `${GITHUB_REPO_SUB}/${REG_SUIT_PUBLISHER_ON_MAIN}`,
            ],
          },
          StringLike: {
            "token.actions.githubusercontent.com:sub": [
              `repo:${GITHUB_REPO_SUB}:pull_request`,
              `repo:${GITHUB_REPO_SUB}:ref:refs/heads/main`,
            ],
          },
        },
        "sts:AssumeRoleWithWebIdentity",
      ),
      description:
        "Assumed only by main's .github/workflows/reg-suit-publish.yml, called from ci.yml's visual-publish job, to upload prebuilt reg-suit snapshots to the visual bucket. Cannot delete objects or touch any other resource.",
      maxSessionDuration: cdk.Duration.hours(1),
    });
    regSuitRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ListVisualBucket",
        actions: ["s3:ListBucket", "s3:GetBucketLocation"],
        resources: [bucket.bucketArn],
      }),
    );
    regSuitRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadWriteVisualSnapshots",
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [bucket.arnForObjects("*")],
      }),
    );
    regSuitRole.addToPolicy(denyReadingAnySecret());
    new cdk.CfnOutput(this, "GitHubActionsRegSuitRoleArn", {
      value: regSuitRole.roleArn,
      description:
        "role-to-assume for main's reusable publisher (reg-suit-publish.yml@main) called by .github/workflows/ci.yml's visual-publish job. Store as the AWS_REG_SUIT_ROLE_ARN repository variable.",
    });

    // The monthly restore drill's identity (issue #2986): `.github/workflows/restore-drill.yml`
    // reads the newest full-cluster dump with it. The dump holds every password hash and medical
    // answer in the platform, so this is the one role in the stack that can read one back, and it
    // is as narrow as that allows. **Trusted from the `restore-drill` GitHub environment alone**
    // (not `*`, not a branch, not a pull request): that environment's required reviewer and its
    // `main`-only branch rule are what keep a pushed branch from assuming it, which is why the
    // runbook makes them a precondition. **Read-only**: list and get under the dump prefix, no
    // write, no delete, nothing on the bundle bucket, and the same unscoped Deny on reading any
    // secret the other CI roles carry. The weekly writer (`DatabaseDumpRole`) stays write-only.
    const restoreDrillRole = new iam.Role(this, "GitHubActionsRestoreDrillRole", {
      roleName: "diveday-github-actions-restore-drill",
      assumedBy: githubActionsPrincipal(`repo:${GITHUB_REPO_SUB}:environment:restore-drill`),
      description:
        "Assumed by .github/workflows/restore-drill.yml to read database dumps. List and get under the dump prefix only; cannot write, delete or read a secret.",
      maxSessionDuration: cdk.Duration.hours(1),
    });
    restoreDrillRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ListDumpPrefixForRestoreDrill",
        actions: ["s3:ListBucket"],
        resources: [databaseDumpBucket.bucketArn],
        conditions: { StringLike: { "s3:prefix": [`${DUMP_PREFIX}*`] } },
      }),
    );
    restoreDrillRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadDumpPrefixForRestoreDrill",
        actions: ["s3:GetObject"],
        resources: [databaseDumpBucket.arnForObjects(`${DUMP_PREFIX}*`)],
      }),
    );
    // Signing in to ECR Public lifts the anonymous pull limit that GitHub's shared runner addresses
    // exhaust (`toomanyrequests: Data limit exceeded`, 2026-10-29), without which the drill cannot
    // pull the Postgres image it restores with. Both actions only mint a pull token for a public
    // registry: they read nothing in this account, and AWS accepts no resource narrower than "*".
    // The bearer-token action carries no `sts:AWSServiceName` condition: the real call does not
    // present that key (the first deploy with it still got AccessDenied, 2026-10-29), though
    // `iam simulate-principal-policy` with the key supplied says allowed. The role holds nothing
    // another service's bearer token could be spent on.
    restoreDrillRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "SignInToEcrPublicForRestoreDrill",
        actions: ["ecr-public:GetAuthorizationToken"],
        resources: ["*"],
      }),
    );
    restoreDrillRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "BearerTokenForEcrPublicSignIn",
        actions: ["sts:GetServiceBearerToken"],
        resources: ["*"],
      }),
    );
    restoreDrillRole.addToPolicy(denyReadingAnySecret());
    new cdk.CfnOutput(this, "GitHubActionsRestoreDrillRoleArn", {
      value: restoreDrillRole.roleArn,
      description:
        "role-to-assume for .github/workflows/restore-drill.yml. Store as the RESTORE_DRILL_ROLE_ARN variable on the restore-drill GitHub environment (manual action restore-drill-role-variable).",
    });

    const cdkDiffRole = new iam.Role(this, "GitHubActionsCdkDiffRole", {
      roleName: "diveday-github-actions-cdk-diff",
      assumedBy: githubActionsPrincipal(`repo:${GITHUB_REPO_SUB}:*`),
      description:
        "Assumed by .github/workflows/infra.yml to run `cdk diff` against the deployed stack. Can create and discard a change set; never executes one.",
      maxSessionDuration: cdk.Duration.hours(1),
    });
    cdkDiffRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "DiffAgainstDeployedStack",
        actions: [
          "cloudformation:DescribeStacks",
          "cloudformation:GetTemplate",
          "cloudformation:CreateChangeSet",
          "cloudformation:DescribeChangeSet",
          "cloudformation:DeleteChangeSet",
        ],
        resources: cdkStackArns,
      }),
    );
    cdkDiffRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "PassExecutionRoleForDiff",
        actions: ["iam:PassRole"],
        resources: bootstrapRoleArns("cfn-exec-role"),
        conditions: {
          StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" },
        },
      }),
    );
    // CDK inspects bootstrap outputs before publishing the template. This is
    // read-only and does not grant change-set operations on the toolkit stack.
    cdkDiffRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadBootstrapStackForDiff",
        actions: ["cloudformation:DescribeStacks"],
        resources: deploymentRegions.map(
          (region) =>
            `arn:${this.partition}:cloudformation:${region}:${this.account}:stack/CDKToolkit/*`,
        ),
      }),
    );
    cdkDiffRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadBootstrapVersion",
        actions: ["ssm:GetParameter"],
        resources: bootstrapVersionParameterArns,
      }),
    );
    // The change set itself reads the published template back. `cdk diff`
    // hands CloudFormation an S3 URL (the template is past the 51,200-byte
    // inline limit, and CDK uses the URL for every stack once it has published
    // one), and CloudFormation fetches that object with the *caller's*
    // credentials -- this role's, not file-publishing-role's. Without the read,
    // CreateChangeSet fails and CDK prints "Could not create a change set, will
    // base the diff on template differences", then diffs text only (no
    // replacement information). Read-only, on the bootstrap staging bucket's
    // template objects alone; the publish-side write stays with the assumed role.
    cdkDiffRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadPublishedTemplates",
        actions: ["s3:GetObject"],
        resources: deploymentRegions.map(
          (region) =>
            `arn:${this.partition}:s3:::cdk-${bootstrapQualifier}-assets-${this.account}-${region}/*`,
        ),
      }),
    );
    // `cdk diff` always publishes the stack template as an asset before
    // comparing it -- this stack's template is well past the 51,200-byte
    // inline limit -- and same-account role assumption needs the calling
    // identity's own policy to allow it, not just the bootstrap role's trust
    // policy (which already trusts this whole account). Without this,
    // file-publishing-role's own assume-role call fails, CDK falls back to a
    // template-only diff with no real change set, and that fallback silently
    // reports "no differences" even when the template plainly changed --
    // found and fixed 2026-08-12, ADR 20260812-diff-role-assumes-file-publishing-role,
    // the first time this role got past OIDC far enough to reach this step.
    // Only file-publishing-role: this stack does no context lookups (no
    // `Vpc.fromLookup`, no `StringParameter.valueFromLookup`) and publishes
    // no container images, so lookup-role and image-publishing-role would be
    // unused scope on a role reachable from any branch's `pull_request` run.
    // deploy-role is deliberately absent -- this role creates and discards a
    // change set, never executes one (see its description above).
    // sts:AssumeRole hands over file-publishing-role's *entire* own policy for
    // the resulting session -- it is not intersected with cdkDiffRole's own
    // (the denyReadingAnySecret() below never applies to it). That policy is
    // S3 (read/write/delete/list) and KMS on the CDK bootstrap staging
    // bucket -- bucket-wide, not scoped to this stack's own template object --
    // plus no secretsmanager/cloudformation/iam access at all today; see the
    // ADR's Consequences section before assuming that stays true if this
    // stack (or another CDK app sharing this account) ever gains a file
    // asset.
    cdkDiffRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "AssumeCdkFilePublishingRole",
        actions: ["sts:AssumeRole"],
        resources: bootstrapRoleArns("file-publishing-role"),
      }),
    );
    cdkDiffRole.addToPolicy(denyReadingAnySecret());

    // The secret contains only the public placeholder in the synthesized
    // template. The approved infra-deploy workflow replaces it from Neon's API
    // after deployment; the real URI never enters CloudFormation state.
    const dumpConnectionSecret = new secretsmanager.Secret(this, "DatabaseDumpConnection", {
      secretName: DUMP_CONNECTION_SECRET_NAME,
      description:
        "The direct (non-pooled) Postgres connection string the weekly pg_dump uses. The infra-deploy workflow provisions it from Neon's Management API after deployment.",
      secretStringValue: cdk.SecretValue.unsafePlainText("unset"),
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const cdkDeployRole = new iam.Role(this, "GitHubActionsCdkDeployRole", {
      roleName: "diveday-github-actions-cdk-deploy",
      assumedBy: githubActionsPrincipal(
        `repo:${GITHUB_REPO_SUB}:environment:${GITHUB_DEPLOY_ENVIRONMENT}`,
      ),
      description:
        "Assumed by .github/workflows/infra.yml's deploy job, gated on the infra-deploy GitHub Environment's required reviewer.",
      maxSessionDuration: cdk.Duration.hours(1),
    });
    // Same four ARNs S5's cdk-deployer user holds sts:AssumeRole on -- the
    // bootstrap roles are what actually carry deploy-time permissions under the
    // modern CDK synthesizer, so this identity needs nothing broader than they
    // do.
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "AssumeCdkBootstrapRoles",
        actions: ["sts:AssumeRole"],
        resources: [
          ...bootstrapRoleArns("deploy-role"),
          ...bootstrapRoleArns("file-publishing-role"),
          ...bootstrapRoleArns("image-publishing-role"),
          ...bootstrapRoleArns("lookup-role"),
        ],
      }),
    );
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "DeployTheStack",
        actions: [
          "cloudformation:DescribeStacks",
          "cloudformation:GetTemplate",
          "cloudformation:CreateChangeSet",
          "cloudformation:DescribeChangeSet",
          "cloudformation:ExecuteChangeSet",
          "cloudformation:DeleteChangeSet",
        ],
        resources: cdkStackArns,
      }),
    );
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadBootstrapVersion",
        actions: ["ssm:GetParameter"],
        resources: bootstrapVersionParameterArns,
      }),
    );
    // The post-deploy wizard's Vercel-sync step (scripts/import-vercel-env.mjs)
    // diffs against a fingerprint checkpoint in Parameter Store, keyed by
    // environment (ADR 20260811-vercel-sync-checkpoint-in-ssm) -- not a
    // CDK-managed resource, so this is a name-pattern grant rather than a
    // reference to a construct. Read and write, scoped to that one path prefix
    // only: nothing else this role does touches Parameter Store.
    const vercelSyncParameterArn = `arn:${this.partition}:ssm:${this.region}:${this.account}:parameter/diveday/env-sync/vercel/*`;
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadWriteVercelSyncCheckpoint",
        actions: ["ssm:GetParameter", "ssm:PutParameter"],
        resources: [vercelSyncParameterArn],
      }),
    );
    // The wizard's last step writes this identity's DKIM tokens into DNS, and
    // reads them back out of SES first (`aws sesv2 get-email-identity
    // --query DkimAttributes.Tokens`). Read-only, and scoped to the one
    // identity the email stack creates: the tokens it returns are published as
    // public CNAME records by construction, so this discloses nothing the
    // zone file does not already say out loud. Found by a real CI deploy on
    // 2026-08-12 that got through every other wizard step and then hit
    // AccessDeniedException here.
    //
    // `region: SES_REGION`, not this stack's own: an identity ARN names the
    // region the identity lives in, and the wizard calls `aws sesv2
    // get-email-identity --region` there. A grant on the wrong region's ARN
    // matches nothing and fails exactly as an absent grant does.
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadSesIdentityDkimTokens",
        actions: ["ses:GetEmailIdentity"],
        resources: [
          this.formatArn({
            service: "ses",
            region: SES_REGION,
            resource: "identity",
            resourceName: sesEmailDomain,
          }),
        ],
      }),
    );
    // Scoped reads for the post-deploy wizard and Neon dump provisioning. The
    // value from Neon is read only to compare it with the stored URI before a
    // put; neither secret grants access to any other secret in the account.
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadCredentialsDocumentForPostDeployWizard",
        actions: ["secretsmanager:GetSecretValue"],
        resources: [credentialsSecret.secretArn],
      }),
    );
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "ReadAndUpdateDatabaseDumpConnection",
        actions: ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue"],
        resources: [dumpConnectionSecret.secretArn],
      }),
    );
    cdkDeployRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "NeverReadAnyOtherSecretValue",
        effect: iam.Effect.DENY,
        actions: ["secretsmanager:GetSecretValue"],
        notResources: [credentialsSecret.secretArn, dumpConnectionSecret.secretArn],
      }),
    );

    new cdk.CfnOutput(this, "GitHubActionsCdkDiffRoleArn", {
      value: cdkDiffRole.roleArn,
      description:
        "role-to-assume for .github/workflows/infra.yml's diff job. Store as the AWS_CDK_DIFF_ROLE_ARN repository variable (manual action, S17).",
    });
    new cdk.CfnOutput(this, "GitHubActionsCdkDeployRoleArn", {
      value: cdkDeployRole.roleArn,
      description:
        "role-to-assume for .github/workflows/infra.yml's deploy job. Store as the AWS_CDK_DEPLOY_ROLE_ARN repository variable (manual action, S17).",
    });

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
  }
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
        readFileSync(path.join(__dirname, "..", "..", "config", "crons.json"), "utf8"),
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
        bundleLambdaHandler(path.join(__dirname, "cron-dispatcher-handler.ts")),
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
    dumpRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "WriteDatabaseDumpsOnly",
        actions: ["s3:PutObject", "s3:AbortMultipartUpload"],
        resources: [databaseDumpBucket.arnForObjects(`${DUMP_PREFIX}*`)],
      }),
    );
    dumpRole.addToPolicy(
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
    cdkDeployRole.addToPolicy(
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
    dumpSchedulerRole.addToPolicy(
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
        bundleLambdaHandler(path.join(__dirname, "visual-bucket-pruner-handler.ts")),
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

    // 23. The account's audit trail -- see ADR 20261014-account-audit-trail.
    // Until this existed the account recorded nothing about who created a
    // key, opened a bucket or changed a policy (AWS Trusted Advisor, 2026-10-14:
    // CloudTrail off in all 17 regions). One multi-region trail of management
    // events, read and write, is the copy AWS does not charge for; the only
    // cost is the bucket's bytes.
    //
    // Not versioned, for the reason the dump bucket is not (S11): a lifecycle
    // expiry on a versioned bucket keeps the bytes. RETAIN, because an audit
    // log that a `cdk destroy` deletes is the one log a destroy should leave
    // behind. Integrity comes from CloudTrail's own digest files
    // (`enableFileValidation`), not from versioning. No CloudWatch Logs copy:
    // nobody reads it as a stream, and ingestion is the part that costs.
    const auditTrailBucket = new s3.Bucket(this, "AuditTrailBucket", {
      bucketName: this.node.tryGetContext("auditTrailBucketName") || "diveday-audit-trail",
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: false,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: "expire-audit-trail",
          enabled: true,
          expiration: cdk.Duration.days(AUDIT_TRAIL_RETENTION_DAYS),
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
    });

    new cloudtrail.Trail(this, "AuditTrail", {
      trailName: "diveday-audit-trail",
      bucket: auditTrailBucket,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
      managementEvents: cloudtrail.ReadWriteType.ALL,
      sendToCloudWatchLogs: false,
    });

    new cdk.CfnOutput(this, "AuditTrailBucketName", {
      value: auditTrailBucket.bucketName,
      description: `Where the account's CloudTrail (diveday-audit-trail) writes management events from every region. Objects expire after ${AUDIT_TRAIL_RETENTION_DAYS} days. Search recent events with: aws cloudtrail lookup-events --max-results 20`,
    });
  }

  /**
   * The alternate domain name the media distribution answers on, or `undefined`
   * for the `d111111abcdef8.cloudfront.net` one AWS assigns.
   *
   * **Two context values, and neither is useful without the other.** CloudFront
   * will not accept an alias without a certificate covering it, and a
   * certificate for CloudFront must live in **us-east-1** whatever region the
   * rest of this stack is in. `PRIMARY_REGION` happens to be us-east-1 today
   * (ADR 20260924-one-region-in-us-east-1), but it is a line meant to be able
   * to move, so the certificate is imported by ARN rather than built here or
   * in `GlobalStack`, because
   * `stack-config.ts` joins the three stacks by nothing at synth on purpose,
   * and because a CDK-created certificate would not help anyway: authoritative
   * DNS for `dive.day` is Vercel (S17, `ses-dkim-dns` says why), so validation is
   * a record a human pastes there, and CloudFormation would sit on the deploy
   * for hours waiting for it.
   *
   * So both values are facts a human establishes once and records in cdk.json,
   * the same shape as `cloudfrontVerified` and for the same reason: the
   * committed value is what keeps a workflow deploy and a laptop deploy in the
   * same state. `media-domain-name` in S17 is the procedure.
   *
   * Half-configured is a synth-time failure rather than a silent fallback. The
   * quiet version of this -- ignore the alias when the certificate is missing --
   * deploys a distribution nobody asked for on a domain that resolves to it and
   * answers every request with a TLS error, and does it *looking* successful.
   */
  private mediaDomainFromContext(): string | undefined {
    const domainName = String(this.node.tryGetContext("mediaDomainName") ?? "").trim();
    const certificateArn = String(this.node.tryGetContext("mediaCertificateArn") ?? "").trim();
    if (!domainName && !certificateArn) return undefined;
    if (!domainName || !certificateArn) {
      throw new Error(
        "mediaDomainName and mediaCertificateArn go together: a CloudFront alias needs a " +
          "certificate covering it, and a certificate with no alias is billed for nothing. " +
          "Set both in cdk.json, or neither. See manual action media-domain-name.",
      );
    }
    // The trailing `[a-z]{2,}` is not decoration: without it every label of
    // `169.254.169.254` matches, and that value would reach next.config.ts's
    // `remotePatterns` as `{ hostname: "169.254.169.254", pathname: "/**" }` --
    // making the link-local metadata address allowlisted by *our* layer, with
    // only Next's own private-IP guard left between it and
    // `/_next/image?url=...`. Nobody can reach that state without an ACM
    // certificate (which cannot be issued for an IP) and a committed cdk.json
    // edit, so this refuses a misconfiguration rather than an attack. It is
    // still ours to refuse rather than somebody else's to catch.
    if (
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/.test(
        domainName,
      )
    ) {
      throw new Error(
        `mediaDomainName ${JSON.stringify(domainName)} is not a hostname. It is interpolated ` +
          "into MEDIA_PUBLIC_URL_BASE, which src/lib/platform/storage/blob-host.ts turns into an origin " +
          "allowlist, next.config.ts turns into an image-optimizer allowlist, and " +
          "src/features/platform/content-security-policy.ts turns into an img-src source.",
      );
    }
    return domainName;
  }

  /**
   * The media read path (S11b), built only on an account CloudFront has
   * verified -- see the `cloudfrontVerified` note at the call site.
   */
  private buildMediaDistribution(
    mediaBucket: s3.IBucket,
    domainName: string | undefined,
  ): cloudfront.Distribution {
    const mediaOrigin = origins.S3BucketOrigin.withOriginAccessControl(mediaBucket);
    // **The app's own security headers do not reach here.**
    // `src/features/platform/security-headers.ts` is a Next `headers()` rule, so it applies to
    // responses Next serves and to nothing CloudFront serves. This was the
    // AWS-managed `CORS_ALLOW_ALL_ORIGINS` policy alone, which adds
    // `Access-Control-Allow-Origin: *` and no `nosniff` at all.
    //
    // Not exploitable today, and the reason is worth stating so nobody relaxes
    // it by accident: every object under the six public prefixes goes through
    // `storeImage` -> `processImage` (src/lib/platform/storage/index.ts), which refuses
    // anything outside `ALLOWED_IMAGE_CONTENT_TYPES`, re-encodes to JPEG and
    // forces a `.jpg` name, so no attacker-controlled HTML or SVG can be stored
    // where the CDN can serve it. A PDF only ever lands under `import-*` or
    // `medical-clearances/`, which have no behaviour here.
    //
    // What changes is the *consequence* of that ever slipping. On the
    // AWS-assigned `*.cloudfront.net` domain the media host is a different
    // **site** -- cloudfront.net is on the Public Suffix List -- so script
    // executing there could touch nothing of DiveDay's. On `media.dive.day` it
    // is the same registrable domain: it could set cookies on `.dive.day`, and
    // it is same-site for any `SameSite=Lax` or `Sec-Fetch-Site` reasoning
    // anywhere in the app. `nosniff` keeps a mislabelled object from being
    // rendered as a document, and the `sandbox` policy keeps a document that
    // does get rendered from running anything. Both are inert for an `<img>`,
    // which is the only way these objects are meant to be read.
    const publicMediaHeaders = new cloudfront.ResponseHeadersPolicy(this, "MediaResponseHeaders", {
      comment: "DiveDay media -- allow-all CORS, plus the headers Next cannot reach",
      corsBehavior: {
        // The managed policy this replaces, spelled out: media is read from
        // pages and canvases that are not this origin.
        accessControlAllowOrigins: ["*"],
        accessControlAllowHeaders: ["*"],
        accessControlAllowMethods: ["GET", "HEAD", "OPTIONS"],
        accessControlAllowCredentials: false,
        originOverride: true,
      },
      securityHeadersBehavior: {
        contentTypeOptions: { override: true },
        // CloudFront refuses `Content-Security-Policy` as a custom header --
        // it is one of the headers only `securityHeadersBehavior` may set, and
        // the stack fails to deploy with `InvalidRequest` otherwise. A policy
        // string is a directive list, and a list of one is a policy: `sandbox`
        // alone is the whole directive here.
        contentSecurityPolicy: { contentSecurityPolicy: "sandbox", override: true },
      },
    });
    const publicMediaBehavior: cloudfront.BehaviorOptions = {
      origin: mediaOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      responseHeadersPolicy: publicMediaHeaders,
      compress: true,
    };
    const mediaDistribution = new cloudfront.Distribution(this, "MediaDistribution", {
      comment: "DiveDay media (AWS-8) -- public prefixes only",
      // An origin that does not exist, on a reserved TLD that can never resolve.
      // Every request not matching one of the behaviours below lands here,
      // so it never reaches the bucket -- `import-waivers/` and
      // `import-receipts/` have no route out of it at all. The viewer gets a
      // gateway error rather than a tidy 403, which is the trade for keeping
      // this a configuration rather than a CloudFront Function to maintain: the
      // property being bought is that the object is not served, and nobody
      // legitimate ever lands here.
      defaultBehavior: {
        origin: new origins.HttpOrigin("diveday-media-no-public-default.invalid", {
          customHeaders: { "x-diveday-blocked": "1" },
        }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      },
      additionalBehaviors: Object.fromEntries(
        PUBLIC_MEDIA_PREFIXES.map((prefix) => [`${prefix}/*`, publicMediaBehavior]),
      ),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      enableLogging: false,
      // Absent, this is the AWS-assigned `*.cloudfront.net` domain and nothing
      // below applies. An alias costs nothing -- CloudFront does not bill for
      // alternate domain names and an ACM certificate used by CloudFront is
      // free -- so what it buys is the only question, and the answer is at the
      // MEDIA_PUBLIC_URL_BASE assignment in S11: a URL that outlives this
      // distribution. See `mediaDomainFromContext`.
      ...(domainName
        ? {
            domainNames: [domainName],
            certificate: acm.Certificate.fromCertificateArn(
              this,
              "MediaCertificate",
              String(this.node.tryGetContext("mediaCertificateArn")).trim(),
            ),
            // Explicit rather than inherited: CDK's default moves between
            // versions, and this is a viewer-facing TLS floor rather than an
            // implementation detail. 2021 drops TLS 1.0 and 1.1 entirely.
            minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
          }
        : {}),
    });

    new cdk.CfnOutput(this, "MediaDistributionDomain", {
      value: mediaDistribution.distributionDomainName,
      description:
        "CloudFront domain serving the seven public media prefixes (arrival, courses, dive-sites, recap, shop-heroes, shop-logos, staff-profiles). Any other path reaches no origin, so import-*, medical-clearances and private-person-photos are never served -- see AWS-8 in docs/architecture/aws-migration-dossier.md. This is also the CNAME target when mediaDomainName is set: the alias answers, this value is what it points at.",
    });
    return mediaDistribution;
  }
}
