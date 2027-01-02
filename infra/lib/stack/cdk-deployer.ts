import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { InfraStack } from "../infra-stack";
import { DEPLOY_REGIONS } from "../stack-config";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import { cdkStackArnsFor } from "./shared";

export function addCdkDeployer(
  this: InfraStack,
  ctx: ReturnType<typeof readPreamble> & ReturnType<typeof addRegSuit>,
) {
  const { bucket, mintAccessKey, offDotenvCredentials } = ctx;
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

  deployerUser.addToPrincipalPolicy(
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
  deployerUser.addToPrincipalPolicy(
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

  return {
    bootstrapQualifier,
    bootstrapRoleArns,
    bootstrapVersionParameterArns,
    deploymentRegions,
  };
}
