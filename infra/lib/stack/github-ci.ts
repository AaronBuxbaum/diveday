import * as cdk from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { InfraStack } from "../infra-stack";
import { SES_REGION } from "../stack-config";
import type { addBackups } from "./backups";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { addCredentialsSecret } from "./credentials-secret";
import type { addManualActions } from "./manual-actions";
import type { addObservability } from "./observability";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import {
  AWS_DEPLOY_WORKFLOW_ON_MAIN,
  cdkStackArnsFor,
  DUMP_CONNECTION_SECRET_NAME,
  DUMP_PREFIX,
  GITHUB_DEPLOY_ENVIRONMENT,
  GITHUB_REPO_SUB,
  REG_SUIT_PUBLISHER_ON_MAIN,
} from "./shared";
import type { addSms } from "./sms";

export function addGithubCi(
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
    ReturnType<typeof addManualActions>,
) {
  const {
    bootstrapQualifier,
    bootstrapRoleArns,
    bootstrapVersionParameterArns,
    bucket,
    credentialsSecret,
    databaseDumpBucket,
    deploymentRegions,
    sesEmailDomain,
  } = ctx;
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
    .node.findChild("Handler");
  if (!(oidcProviderHandler instanceof cdk.CfnResource)) {
    throw new Error("The OIDC provider's handler is no longer a plain CloudFormation resource");
  }
  const oidcProviderHandlerLogs = new logs.LogGroup(this, "GitHubActionsOidcProviderHandlerLogs", {
    logGroupName: "/aws/lambda/diveday-oidc-provider-handler",
    retention: logs.RetentionDays.ONE_MONTH,
    removalPolicy: cdk.RemovalPolicy.DESTROY,
  });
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
  // runs, at the ref it was called by: `visual.yml` (called by `ci.yml`) calls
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
      "Assumed only by main's .github/workflows/reg-suit-publish.yml, called from the visual-publish job of .github/workflows/visual.yml (which ci.yml calls), to upload prebuilt reg-suit snapshots to the visual bucket. Cannot delete objects or touch any other resource.",
    maxSessionDuration: cdk.Duration.hours(1),
  });
  regSuitRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "ListVisualBucket",
      actions: ["s3:ListBucket", "s3:GetBucketLocation"],
      resources: [bucket.bucketArn],
    }),
  );
  regSuitRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "ReadWriteVisualSnapshots",
      actions: ["s3:GetObject", "s3:PutObject"],
      resources: [bucket.arnForObjects("*")],
    }),
  );
  regSuitRole.addToPrincipalPolicy(denyReadingAnySecret());
  new cdk.CfnOutput(this, "GitHubActionsRegSuitRoleArn", {
    value: regSuitRole.roleArn,
    description:
      "role-to-assume for main's reusable publisher (reg-suit-publish.yml@main) called by the visual-publish job of .github/workflows/visual.yml, which ci.yml calls. Store as the AWS_REG_SUIT_ROLE_ARN repository variable.",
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
  restoreDrillRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "ListDumpPrefixForRestoreDrill",
      actions: ["s3:ListBucket"],
      resources: [databaseDumpBucket.bucketArn],
      conditions: { StringLike: { "s3:prefix": [`${DUMP_PREFIX}*`] } },
    }),
  );
  restoreDrillRole.addToPrincipalPolicy(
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
  restoreDrillRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "SignInToEcrPublicForRestoreDrill",
      actions: ["ecr-public:GetAuthorizationToken"],
      resources: ["*"],
    }),
  );
  restoreDrillRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "BearerTokenForEcrPublicSignIn",
      actions: ["sts:GetServiceBearerToken"],
      resources: ["*"],
    }),
  );
  restoreDrillRole.addToPrincipalPolicy(denyReadingAnySecret());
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
  cdkDiffRole.addToPrincipalPolicy(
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
  cdkDiffRole.addToPrincipalPolicy(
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
  cdkDiffRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "ReadBootstrapStackForDiff",
      actions: ["cloudformation:DescribeStacks"],
      resources: deploymentRegions.map(
        (region) =>
          `arn:${this.partition}:cloudformation:${region}:${this.account}:stack/CDKToolkit/*`,
      ),
    }),
  );
  cdkDiffRole.addToPrincipalPolicy(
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
  cdkDiffRole.addToPrincipalPolicy(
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
  cdkDiffRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "AssumeCdkFilePublishingRole",
      actions: ["sts:AssumeRole"],
      resources: bootstrapRoleArns("file-publishing-role"),
    }),
  );
  cdkDiffRole.addToPrincipalPolicy(denyReadingAnySecret());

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
  const deployStatements = () => [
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
    new iam.PolicyStatement({
      sid: "ReadBootstrapVersion",
      actions: ["ssm:GetParameter"],
      resources: bootstrapVersionParameterArns,
    }),
  ];
  for (const statement of deployStatements()) cdkDeployRole.addToPrincipalPolicy(statement);

  // Merged to main is deployed (ADR 20270102-deploy-to-aws-on-merge). No environment and no reviewer: the
  // merge is the approval, so the trust names main's own copy of the one workflow that may use it. A pull
  // request's edited copy carries its own ref in `job_workflow_ref` and is refused.
  const mainDeployRole = new iam.Role(this, "GitHubActionsMainDeployRole", {
    roleName: "diveday-github-actions-main-deploy",
    assumedBy: new iam.FederatedPrincipal(
      githubActionsOidcProvider.openIdConnectProviderArn,
      {
        StringEquals: {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": `repo:${GITHUB_REPO_SUB}:ref:refs/heads/main`,
          "token.actions.githubusercontent.com:job_workflow_ref": [
            `AaronBuxbaum/diveday/${AWS_DEPLOY_WORKFLOW_ON_MAIN}`,
            `${GITHUB_REPO_SUB}/${AWS_DEPLOY_WORKFLOW_ON_MAIN}`,
          ],
        },
      },
      "sts:AssumeRoleWithWebIdentity",
    ),
    description:
      "Assumed only by main's .github/workflows/aws-deploy.yml, to deploy the infrastructure of a commit whose CI on main is green. Reads no secret.",
    maxSessionDuration: cdk.Duration.hours(1),
  });
  for (const statement of deployStatements()) mainDeployRole.addToPrincipalPolicy(statement);
  mainDeployRole.addToPrincipalPolicy(denyReadingAnySecret());
  new cdk.CfnOutput(this, "GitHubActionsMainDeployRoleArn", {
    value: mainDeployRole.roleArn,
    description:
      "role-to-assume for .github/workflows/aws-deploy.yml. Stored as the AWS_MAIN_DEPLOY_ROLE_ARN repository variable, which is also what switches that workflow on (manual action, S17).",
  });

  // The post-deploy wizard's Vercel-sync step (scripts/import-vercel-env.mjs)
  // diffs against a fingerprint checkpoint in Parameter Store, keyed by
  // environment (ADR 20260811-vercel-sync-checkpoint-in-ssm) -- not a
  // CDK-managed resource, so this is a name-pattern grant rather than a
  // reference to a construct. Read and write, scoped to that one path prefix
  // only: nothing else this role does touches Parameter Store.
  const vercelSyncParameterArn = `arn:${this.partition}:ssm:${this.region}:${this.account}:parameter/diveday/env-sync/vercel/*`;
  cdkDeployRole.addToPrincipalPolicy(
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
  cdkDeployRole.addToPrincipalPolicy(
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
  cdkDeployRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "ReadCredentialsDocumentForPostDeployWizard",
      actions: ["secretsmanager:GetSecretValue"],
      resources: [credentialsSecret.secretArn],
    }),
  );
  cdkDeployRole.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: "ReadAndUpdateDatabaseDumpConnection",
      actions: ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue"],
      resources: [dumpConnectionSecret.secretArn],
    }),
  );
  cdkDeployRole.addToPrincipalPolicy(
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

  return { cdkDeployRole, dumpConnectionSecret };
}
