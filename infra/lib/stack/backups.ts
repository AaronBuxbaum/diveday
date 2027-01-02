import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as s3 from "aws-cdk-lib/aws-s3";
import type { InfraStack } from "../infra-stack";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import {
  BACKUP_UPLOADER_USER_NAME,
  DUMP_RETENTION_DAYS,
  EXPORT_PREFIX,
  MEDIA_UPLOADER_USER_NAME,
  MEDIA_WRITE_PREFIXES,
  MEDICAL_CLEARANCE_PREFIX,
} from "./shared";
import type { addSms } from "./sms";

export function addBackups(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails> &
    ReturnType<typeof addSesCredential> &
    ReturnType<typeof addSms>,
) {
  const { envValues, mintAccessKey } = ctx;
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

  backupUploaderUser.addToPrincipalPolicy(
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

  mediaUploaderUser.addToPrincipalPolicy(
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

  mediaUploaderUser.addToPrincipalPolicy(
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
  mediaUploaderUser.addToPrincipalPolicy(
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

  return { backupBucket, backupBucketName, cloudfrontVerified, databaseDumpBucket };
}
