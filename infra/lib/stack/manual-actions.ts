import * as cdk from "aws-cdk-lib";
import type { InfraStack } from "../infra-stack";
import type { ManualAction } from "../manual-actions";
import { DEPLOY_REGIONS, ROUTE53_METRICS_REGION, SES_REGION } from "../stack-config";
import type { addBackups } from "./backups";
import type { addCdkDeployer } from "./cdk-deployer";
import type { addCostGuardrails } from "./cost-guardrails";
import type { addCredentialsSecret } from "./credentials-secret";
import type { addObservability } from "./observability";
import type { readPreamble } from "./preamble";
import type { addRegSuit } from "./reg-suit";
import type { addSesCredential } from "./ses-credential";
import type { addSms } from "./sms";

export function addManualActions(
  this: InfraStack,
  _ctx: ReturnType<typeof readPreamble> &
    ReturnType<typeof addRegSuit> &
    ReturnType<typeof addCdkDeployer> &
    ReturnType<typeof addCostGuardrails> &
    ReturnType<typeof addSesCredential> &
    ReturnType<typeof addSms> &
    ReturnType<typeof addBackups> &
    ReturnType<typeof addObservability> &
    ReturnType<typeof addCredentialsSecret>,
) {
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
        "node scripts/sync-github-cdk-ci-vars.mjs < <(printf 'AWS_CDK_DIFF_ROLE_ARN=%s\\nAWS_CDK_DEPLOY_ROLE_ARN=%s\\nAWS_MAIN_DEPLOY_ROLE_ARN=%s' <GitHubActionsCdkDiffRoleArn output> <GitHubActionsCdkDeployRoleArn output> <GitHubActionsMainDeployRoleArn output>)",
        "node scripts/sync-github-cdk-ci-environment.mjs",
      ],
      produces:
        ".github/workflows/infra.yml's diff job can assume a role on any pull request; its deploy job can only obtain one once a required reviewer approves a run against the infra-deploy environment. Setting AWS_MAIN_DEPLOY_ROLE_ARN switches on .github/workflows/aws-deploy.yml, which deploys each green main.",
      store:
        "GitHub repo Settings -> Environments (infra-deploy) and Settings -> Secrets and variables -> Actions -> Variables (AWS_CDK_DIFF_ROLE_ARN, AWS_CDK_DEPLOY_ROLE_ARN, AWS_MAIN_DEPLOY_ROLE_ARN) -- the CfnOutputs are GitHubActionsCdkDiffRoleArn, GitHubActionsCdkDeployRoleArn and GitHubActionsMainDeployRoleArn.",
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
        "pnpm dlx vercel@69.12.0 --prod --archive=tgz",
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
      id: "app-settings-on-aws",
      title: "Give the app on AWS its settings, then switch its deploys on",
      category: "Credentials",
      when: "once, before the app first deploys to AWS, and after changing any value the app reads",
      why: "The app's deploy reads one secret, diveday/app-settings, and no other. The values a person typed are in .env.manual alone, which neither AWS nor GitHub can read.",
      run: [
        "pnpm infra:deploy (writes .env.vercel from diveday/env and .env.manual)",
        "node scripts/fill-app-settings.mjs .env.vercel",
        "gh variable set AWS_APP_DEPLOY --body true",
      ],
      store:
        "The Secrets Manager secret diveday/app-settings. .env.manual must hold DATABASE_URL and DATABASE_URL_UNPOOLED, which Vercel's Neon integration sets there by itself today.",
      verify: [
        "Run the Deploy to AWS workflow with the newest green commit: the app job ends with the address the app answers at.",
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
        "For each name/value pair in SesDkimRecords: pnpm dlx vercel@69.12.0 dns add dive.day <name-without-.dive.day> CNAME <value>.",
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
        "pnpm dlx vercel@69.12.0 dns rm <the existing mail.ses MX, if one names another region>",
        `pnpm dlx vercel@69.12.0 dns add dive.day mail.ses MX feedback-smtp.${SES_REGION}.amazonses.com 10`,
        "pnpm dlx vercel@69.12.0 dns add dive.day mail.ses TXT 'v=spf1 include:amazonses.com ~all'",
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
        "By hand instead: pnpm dlx vercel@69.12.0 dns add dive.day _dmarc.ses TXT 'v=DMARC1; p=none; rua=mailto:aaron@dive.day'",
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
        "pnpm dlx vercel@69.12.0 dns add dive.day inbound.ses MX inbound-smtp.<region>.amazonses.com 10",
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
        "pnpm dlx vercel@69.12.0 dns add dive.day <the _acme name, without .dive.day> CNAME <the value>",
        "pnpm dlx vercel@69.12.0 dns add dive.day media CNAME <MediaDistributionDomain from the stack outputs>",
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
      note: "Do the DNS CNAME *before* the deploy, not after. The deploy is what flips MEDIA_PUBLIC_URL_BASE to the new name, and a name that does not resolve yet means every photo 404s in the window between. Pre-pilot, the reverse ordering costs a redeploy rather than an incident, but there is no reason to take it. Rows written before this ran keep their cloudfront.net URLs and keep working, but stop being recognised as our own storage by src/lib/platform/blob-host.ts, which gates deletion and the ingest allowlist -- which is fine on a pre-pilot database and is exactly the breakage this action exists to stop happening again later.",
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
      why: "An HTTPS subscription is only real once the endpoint answers SNS's handshake, and both routes answer 503 until their topic ARN is in the app's environment. On a fresh environment the stack therefore creates a subscription the app cannot yet confirm, and SNS deletes it after 48 hours. Nothing else detects this: every hop either side reads healthy while no event ever arrives.",
      run: [
        `aws sns list-subscriptions-by-topic --region ${SES_REGION} --topic-arn <SesEventNotificationsTopicArn>`,
        "aws sns list-subscriptions-by-topic --topic-arn <SmsDeliveryReceiptsTopicArn>",
      ],

      verify: ['Both list a real SubscriptionArn, not "PendingConfirmation".'],
      onFailure:
        '"PendingConfirmation" means the endpoint answered non-2xx -- SES_SNS_TOPIC_ARN or SMS_SNS_TOPIC_ARN is missing from the running app. Set it and redeploy the app. Then, for a pending or an empty list, raise SUBSCRIPTION_ROUND in infra/lib/stack/webhook-topic.ts and deploy: CloudFormation still believes the old subscription exists, so nothing less makes a new one.',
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
  const manualActions = availableManualActions.filter(({ id }) =>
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

  return { manualActions };
}
