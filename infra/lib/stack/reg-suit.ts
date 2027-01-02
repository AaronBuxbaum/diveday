import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as s3 from "aws-cdk-lib/aws-s3";
import type { InfraStack } from "../infra-stack";
import type { readPreamble } from "./preamble";

export function addRegSuit(this: InfraStack, ctx: ReturnType<typeof readPreamble>) {
  const { bucketName, envValues, mintAccessKey, userName } = ctx;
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
  user.addToPrincipalPolicy(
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

  return { bucket, user };
}
