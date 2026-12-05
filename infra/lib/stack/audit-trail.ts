import * as cdk from "aws-cdk-lib";
import * as cloudtrail from "aws-cdk-lib/aws-cloudtrail";
import * as s3 from "aws-cdk-lib/aws-s3";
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
import { AUDIT_TRAIL_RETENTION_DAYS } from "./shared";
import type { addSms } from "./sms";

export function addAuditTrail(
  this: InfraStack,
  _ctx: ReturnType<typeof readPreamble> &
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
