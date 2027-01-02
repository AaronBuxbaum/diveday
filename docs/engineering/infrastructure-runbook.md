# Infrastructure Provisioning Runbook

How to provision and manage AWS infrastructure for DiveDay using the AWS CDK (Cloud Development Kit).

All infrastructure is defined as code under the [infra/](../../infra/) directory in TypeScript.

> [!TIP]
> `pnpm infra:deploy` is the guided path: it creates the env files, then asks whether to update
> Vercel, GitHub, and SES DNS. [manual-actions.md](manual-actions.md) is intentionally short: only
> account approvals that no CLI can perform remain there.
> Before CDK runs, the wrappers verify their selected AWS CLI profile and open `aws login` when the
> console session is absent or expired.

---

## Overview

We use AWS CDK to model, deploy, and update our cloud resources. The infrastructure is **three
stacks**, and one `pnpm infra:deploy` does all of them:

| Stack | Region | Holds |
| --- | --- | --- |
| `DiveDay` (`diveday-infra`) | `us-east-1` (`PRIMARY_REGION`) | everything below |
| `DiveDayEmail` (`diveday-email`) | `us-east-1` (`SES_REGION`) | the SES identity, configuration set, event topic, the two reputation alarms, and the inbound receipt rule set with its bucket and topic — see [§7](#7-ses-email-provider-infra) |
| `DiveDayGlobal` (`diveday-global`) | `us-east-1` (`ROUTE53_METRICS_REGION`) | the external uptime monitor: Route 53 health checks and the alarms on their metric |

Every region and every stack name is one constant in [config/aws-regions.mjs](../../config/aws-regions.mjs).

Neither split is tidiness. Mail is its own stack because SES's production-access sandbox is per
region, so the region mail is sent from is a decision AWS gets a vote in and should stay a one-line
change, even while it agrees with `PRIMARY_REGION` as it does today (ADR
[20260924-one-region-in-us-east-1](../architecture/decisions/20260924-one-region-in-us-east-1.md)). The uptime monitor is its own stack because Route 53
publishes `HealthCheckStatus` to CloudWatch in us-east-1 and nowhere else, so those alarms cannot
follow `PRIMARY_REGION` anywhere (ADR
[20260910-one-region-in-us-east-2](../architecture/decisions/20260910-one-region-in-us-east-2.md)).

Moving the estate is one line here and a runbook everywhere else:
[region-migration.md](region-migration.md).

`DiveDay` provisions:
- An S3 bucket for storing visual regression testing (VRT) baselines and HTML reports.
- A `reg-suit-bot` IAM user with specific S3 read/write permissions.
- A dedicated `cdk-deployer` IAM user that holds **no direct AWS permissions of its own** — only
  `sts:AssumeRole` on the four `cdk bootstrap` roles (deploy / file-publishing / image-publishing /
  lookup) plus read access to stack status and the bootstrap version parameter. Better than handing
  out `AdministratorAccess` directly — the credential is useless outside CloudFormation and revoking
  it is one `DeleteAccessKey` — but **not a privilege boundary**: the deploy role passes an execution
  role that a plain `cdk bootstrap` leaves at `AdministratorAccess`. See
  [who can read it](#who-can-read-it). The stack comments at
  [infra/lib/infra-stack.ts](../../infra/lib/infra-stack.ts) §5 carry the full reasoning.
- Cost guardrails: an `AWS::Budgets::Budget` and AWS Cost Anomaly Detection — see [§6](#6-cost-guardrails) below.
- The `diveday-ses-sender` IAM user and its key, for the app's sole email provider — see [§7](#7-ses-email-provider-infra) below. The identity it sends through is in the other stack; the AWS-side production access and DKIM/MAIL FROM DNS records are still manual steps.
- A versioned, private, retained S3 bucket as the destination for scheduled database export bundles — see [§8](#8-backup-bucket) below.
- HTTPS subscriptions wiring both SNS topics to the app's webhook routes — see [§9](#9-webhook-subscriptions) below. Created on every deploy, no flag required.
- An access key for every one of its eight IAM users, delivered through one Secrets Manager secret
  holding a filled-in application `.env.example` plus named-profile blocks for workstation-only
  credentials, and one stable generated seed that derives the three app secrets — see
  [§10](#10-the-credentials-secret) below.
- An automated daily visual regression bucket pruner (`diveday-visual-bucket-pruner`) that reclaims
  stale PR snapshots from S3 while preserving the active `main` baseline — see
  [§11](#11-visual-regression-bucket-pruner) below.
- A post-deploy wizard that offers Vercel env/deploy, GitHub secret, and Vercel DNS handoffs one
  yes/no question at a time. The short [manual-actions.md](manual-actions.md) contains only
  human account approvals.

---

## 1. AWS Credentials & Authentication

To provision or modify infrastructure, you must authenticate with AWS.

### Installing Prerequisites
Ensure the [AWS CLI](https://aws.amazon.com/cli/) is installed on your local machine.

Two credentials are in play and they are not interchangeable:

| | What it is | What it is for |
| --- | --- | --- |
| **Administrator profile** | An IAM identity that predates this stack, authenticated with `aws login` | Bootstrapping the account, the first deploy, and reading the credentials secret ([§10](#10-the-credentials-secret)). |
| **`cdk-deployer`** | Created *by* this stack; holds `sts:AssumeRole` on the four bootstrap roles and nothing more | Every subsequent `pnpm infra:deploy`. Not granted read on the credentials secret — but it can reach it anyway through the bootstrap roles, so treat it as an admin credential and keep it on your workstation only. See [§10](#10-the-credentials-secret). |

### Option A: Local AWS Profile (Recommended)
Every first-run `pnpm infra:*` command explicitly targets `diveday-admin`, then verifies it with STS
and automatically opens the browser `aws login --profile diveday-admin` flow. That creates the profile
when it does not yet exist and refreshes it when the session expires. Once the stack has been deployed
once, answer yes to the profile prompt after `pnpm infra:deploy`.
Even when an older raw deploy key can complete the CDK deploy, the post-deploy environment sync repeats
that administrator-profile check before it reads `diveday/env`.
It writes the generated identities as named `~/.aws/credentials` profiles — including
`diveday-deployer`, `reg-suit-bot`, and the service identities — while preserving
unrelated profiles. It also writes the `diveday-admin` profile's `PRIMARY_REGION` (`us-east-1`) region to
`~/.aws/config`; the administrator *credential* still predates the stack and must be configured by
you. Before the generated deployer profile exists, the infrastructure commands select
`diveday-admin` whether or not its profile block has been written yet; afterwards `pnpm infra:deploy`,
`pnpm infra:synth`, and `pnpm infra:diff` select `diveday-deployer` by default. No generic deployment
credential belongs in `.env.local`.
If the generated `diveday-deployer` profile cannot call STS, the wrappers automatically switch to
`diveday-admin` and open that profile's browser login rather than trying to authenticate as the
limited deployer identity.

---

## 2. Bootstrapping the Environment

AWS CDK requires one-time bootstrapping of an AWS environment (combination of account and region) before you can deploy any stacks. This process provisions resources CDK needs to operate (like an S3 bucket for staging assets). There is one environment per region the stacks name — one today, `us-east-1`, which all three share — and the wrapper does every one in a single run, reading `DEPLOY_REGIONS` rather than counting them itself.

Bootstrap the intended administrator profile:
```bash
pnpm infra:bootstrap
```

The wrapper opens `aws login` if necessary, resolves the signed-in profile's AWS account with STS,
and requires you to type that 12-digit id before it changes anything. In a non-interactive terminal, pass
`--confirm-account <12-digit-account-id>`. It then uses the S3 Control API to disable
the four account-level Block Public Access flags before it runs `cdk bootstrap`. This permits the
public visual-report bucket; it does not make any other bucket public, and an AWS Organizations
policy can still reject the change. It deliberately does **not** require a root-user credential:
use an administrator identity in the intended root account, not a programmatic root key.

---

## 3. Managing and Deploying Stacks

Once bootstrapped, you can use the package scripts to synthesize, inspect, and deploy your CDK stacks.

### Synthesizing CloudFormation Templates
To translate your TypeScript CDK definitions into raw AWS CloudFormation templates:
```bash
pnpm infra:synth
```

### Comparing Changes (Diff)
Before deploying, always run a diff to preview how your changes will affect the active environment:
```bash
pnpm infra:diff
```

**A green `main` deploys itself** (`.github/workflows/aws-deploy.yml`, ADR
20270102-deploy-to-aws-on-merge), once the repository variable `AWS_MAIN_DEPLOY_ROLE_ARN` is set; the
first reviewed deploy sets it, and deleting it switches this off. Two kinds of change wait for a
person: anything removed or replaced, and a change to the credentials document, which only the
reviewed deploy passes on to Vercel (`scripts/infra-held.mjs`). Waiting holds back the whole commit,
and every commit after it, until someone runs the Infra workflow's `deploy`. One `needs-triage` issue,
"Infra on main is not deployed", names the stacks that differ, and the next empty diff closes it
(`scripts/infra-drift.mjs`); `infra.yml` also checks every Monday. Close it by deploying, not by hand.

### Deploying Stacks
To deploy the stack to AWS:
```bash
pnpm infra:deploy
```

That deploys both stacks. Name one to deploy it alone (`pnpm infra:deploy DiveDay`), which is also
how a `--parameters` value reaches the stack that declares it — unqualified, CloudFormation applies
it to every stack in the deploy and rejects it on the one whose template has no such parameter, so
the wrapper refuses that shape rather than half-doing it.

**The first deploy into a new region is two commands**, because the deployer's own per-region
grants come from the stack it is deploying — until `DiveDay` has landed once there, neither it nor
the CI roles can see `diveday-email` or `diveday-global`, and both the deploy and the PR's
`cdk diff` answer `AccessDenied` on `cloudformation:DescribeStacks`:

```bash
pnpm infra:bootstrap        # admin profile; bootstraps every region in DEPLOY_REGIONS
pnpm infra:deploy DiveDay   # widens the grants
pnpm infra:deploy           # all three stacks; the other two for the first time
```

Every deploy after that is one command again.

**Repairing the diff role's change-set permissions:** if the workflow reports `iam:PassRole`
denied on `cdk-<qualifier>-cfn-exec-role-<account>-<region>`, deploy `DiveDay` from the reviewed
checkout with the existing deployer credentials (`pnpm infra:deploy DiveDay`). The stack grants
only passing that role to CloudFormation, plus read-only bootstrap inspection; it does not grant
the diff identity permission to execute changes. This first application cannot use the strict
diff-gated workflow because that workflow needs the permission being repaired. Rerun Infra after
the deploy succeeds to verify change-set creation. Do not grant deploy-role assumption to the diff role.

After CloudFormation succeeds, the command writes `.env.local`, `.env.vercel`, and `.env.github`,
then checks each optional handoff before asking whether it needs an update: generated AWS CLI
profiles, Vercel Production variables, GitHub visual-test secrets, the CI role-ARN repository
variables, the `infra-deploy` GitHub Environment reviewer, and SES DNS records through Vercel. A
handoff already current is omitted from the wizard; if its read-only check cannot prove that, its
question remains visible and the existing write step reports the failure. The final Vercel
Production deploy question is always explicit because a deploy can be intentional even when every
handoff is current. Press Enter or `n` to skip any shown question; `--no-wizard` skips all of it and
only creates the three files.

The Vercel check reads two witnesses: the hashed checkpoint of what the last sync sent (SSM
`/diveday/env-sync/vercel/production`) and Vercel's own listing (`vercel env ls --environment production --format json`). A
variable missing from Vercel, or one whose readable value differs, is pushed again even when the
checkpoint calls it current; Vercel never returns a sensitive value, so for those only presence is
proved. When Vercel may hold a stale sensitive value (a dashboard edit, a push someone declined),
`pnpm infra:deploy --resync-vercel` ignores the checkpoint and pushes every value. In CI, the `deploy` job answers yes to every shown question
automatically instead — see
[ADR 20260811-ci-deploy-full-wizard](../architecture/decisions/20260811-ci-deploy-full-wizard.md) —
once the required-reviewer approval on `infra-deploy` has already gated the run. SES DNS defaults to
the `dive.day` Vercel zone; set `VERCEL_DNS_ZONE=example.com` for a different authoritative zone. The
Vercel CLI runs as `pnpm dlx vercel@69.12.0`, never a floating version; `scripts/vercel-cli.mjs`
holds the version, and its test holds every workflow and runbook to it.

Each of `.env.local`, `.env.vercel`, and `.env.github` is rendered fresh on every deploy, from
exactly two sources: the `diveday/env` credentials document CloudFormation just produced, and
`.env.manual`, the one file a human edits (`distribute-env.mjs`; ADR
20260812-env-provenance-registry). Neither is a merge against whatever the file already held — a
value typed directly into `.env.local` does not survive the next deploy, and `.env.vercel`/
`.env.github` are never derived from `.env.local` either, only from the same two sources `.env.local`
itself came from. If a value needs to persist across deploys and isn't stack-produced, it belongs in
`.env.manual`, not in the generated file.

Each of these three sync steps only pushes what actually changed, not the whole document every
time — answering "yes" is safe to do on every deploy. DNS records (inline in
`post-deploy-wizard.mjs`) diff against what's already live, by listing the current records first.
If that listing fails the wizard adds nothing, prints the zone and the reason it could not check, and leaves the records for you to add by hand — because `vercel dns add` has no upsert, and a second `v=spf1` TXT on the mail-from domain breaks SPF for every outbound mail the product sends.
Vercel variables (`import-vercel-env.mjs`) and GitHub secrets (`sync-github-secrets.mjs`) can't do
that — every value is pushed `--sensitive`, and Vercel never returns a sensitive value again once
set, exactly like the Actions secrets API never returns a value to any token. Vercel's diff instead
checks a SHA-256 fingerprint of each value against an SSM Parameter Store parameter,
`/diveday/env-sync/vercel/<environment>`, read and written under the same `diveday-admin` profile
this handoff already authenticates on a workstation — or, in CI, under
`GitHubActionsCdkDeployRole`'s own narrow grant on that one parameter path (ADR
20260811-ci-deploy-full-wizard) — never the values themselves (ADR
20260811-vercel-sync-checkpoint-in-ssm). The complete hashed state is checked before the first
Vercel value upload and refreshed after every successful sync, including a no-op, so removed
variables cannot remain in the checkpoint. GitHub's diff still checks a local checkpoint file,
`.env.github.synced`, gitignored, since that sync step has no AWS channel of its own. A value edited
directly in the Vercel dashboard or GitHub UI is invisible to either check and reads as still in
sync.

> [!IMPORTANT]
> `infra:deploy` is a plain `cdk deploy`, so CDK's default `--require-approval broadening` applies:
> a deploy that changes IAM — which is most of them here — stops and asks. That is worth keeping now
> that a deploy can also *rotate* credentials; read the diff it prints rather than reaching for
> `--require-approval never`.

---

## 4. Context Variables & Custom Configuration

You can customize stack properties dynamically during synthesis and deployment using CDK Context.

In our stack:
- `bucketName`: Sets the custom name for the created S3 bucket (default: `diveday-vrt`).
- `userName`: Sets the name for the IAM bot user (default: `reg-suit-bot`).
- `alertEmail` / `monthlyBudgetLimit`: cost guardrails — [§6](#6-cost-guardrails).
- `sesEmailDomain` / `sesMailFromDomain`: SES sending identity and envelope domain — [§7](#7-ses-email-provider-infra).
- `webhookHost`: the app origin whose webhook routes get subscribed to both SNS topics (default: `https://www.dive.day`) — [§9](#9-webhook-subscriptions).
- `backupBucketName`: destination for export bundles — [§8](#8-backup-bucket).
- `cloudfrontVerified`: whether the account may create the media distribution at all —
  [§12](#12-the-media-domain).
- `mediaDomainName` / `mediaCertificateArn`: the alternate domain the media distribution answers on
  — [§12](#12-the-media-domain). Both or neither; half-set fails at synth.

The last three live in `cdk.json` rather than on a command line, deliberately. They describe which
state the *account* is in, and a `--context` flag on one person's terminal makes a workflow deploy
and a laptop deploy disagree about what is deployed.

Pass these values during deployment or synthesis using the `--context` flag:
```bash
pnpm infra:deploy --context bucketName=my-custom-prod-bucket --context userName=my-custom-bot-user
```

> [!IMPORTANT]
> **`CredentialSerial` is a CloudFormation *parameter*, not a context value** — the one input here
> that is not `--context`, and deliberately so. Context is per-invocation, so a rotation done with
> `--context` would be undone by the next deploy that forgot the flag, silently replacing all eight
> keys. CloudFormation remembers a parameter and `cdk deploy` defaults `--previous-parameters` to
> true, so omitting it is a no-op. See [§10](#10-the-credentials-secret).
>
> ```bash
> pnpm infra:deploy --parameters CredentialSerial=2
> ```

---

## 5. Outputs and Environment Configuration

A deploy prints two kinds of output, and the split is deliberate.

**Values you can act on** — names, ARNs, URLs, DNS records. `S3BucketName`, `S3WebsiteURL`,
`BackupBucketName`, `SesDkimRecords`, `SesMailFromRecords`, `SesEventNotificationsTopicArn`,
`SmsDeliveryReceiptsTopicArn`, `CredentialsSecretName`, `CostAlertEmail`, and `RetiredAccessKeys` —
the keys this deploy revoked because an identity held more than one, or `none` in the steady state
(see [§10](#10-the-credentials-secret)).

**The post-deploy handoff** — `PostDeployWizard` points to `pnpm infra:deploy`, which asks only
whether to take the external actions it can execute: Vercel variables, Vercel production deploy,
GitHub visual-test secrets, and SES DNS. [manual-actions.md](manual-actions.md) now contains only
the five account approvals that no CLI can complete.

**No output carries key material.** `cloudformation:DescribeStacks` resolves outputs to plaintext,
and the `cdk-deployer` user holds that permission — so an output
is the one surface where a secret is genuinely exposed rather than merely referenced. Every access
key goes to [§10](#10-the-credentials-secret) instead; `infra/lib/manual-actions.test.ts` fails the
build if one ever appears in an output again.

> [!NOTE]
> The `IAMUserAccessKey` and `IAMUserSecretKey` outputs are gone. They published the `reg-suit-bot`
> secret access key in cleartext to anyone who could describe the stack, which — via
> `bucket.grantReadWrite`'s `s3:DeleteObject*` on an unversioned bucket — meant a credential labelled
> read-only could destroy every visual baseline. Take the same values from the credentials secret.

---

## 6. Cost guardrails

The stack provisions two **alert-only** mechanisms — see
[ADR 20260802-aws-cost-guardrails](../architecture/decisions/20260802-aws-cost-guardrails.md) for
the full reasoning. Neither one ever disables or throttles a resource; both only send email.

- **`AWS::Budgets::Budget`** — a monthly `COST` budget, default $90 (it was $5, then $30 on
  2026-08-12, then $90 on 2026-09-10 when Business Support+ arrived, which was dropped to Basic on 2026-11-02; see the ADR's amendments),
  with five graduated email notifications. Since 2026-09-10 the thresholds are **dollar amounts,
  not percentages** — $30 and $70 of actual spend, the cap itself on *forecasted* spend (an early
  warning before the month even ends), the cap on actual spend, and twice the cap as the "this is
  outside normal bands" siren. $30 is about $11 above the fixed floor, which is what lets it mean
  "something is running that was not running before"; a percentage stopped being able to mean that
  once the floor grew past the cap. The budget has no fixed name (see the troubleshooting note below
  for why); find the AWS-assigned one in the `MonthlyCostGuardrailBudgetName` stack output, or
  Billing and Cost Management -> Budgets in the console.
- **AWS Cost Anomaly Detection** (`diveday-service-cost-anomalies` monitor +
  `diveday-service-cost-anomaly-alerts` subscription) — an AWS-managed, ML-based monitor over
  per-service spend, checked daily, that emails when any single service's cost moves in an
  unexpected way (rate of increase, not just an absolute dollar threshold) with at least $1 of
  impact. This is what catches "spend is accelerating" even while comfortably under the budget cap
  above.

Both use CDK context values, overridable the same way as `bucketName`/`userName`:

```bash
pnpm infra:deploy --context alertEmail=you@example.com --context monthlyBudgetLimit=10
```

- `alertEmail` — where every alert goes (default `alerts@dive.day`, the operational mailbox every
  other alert path in the product already used; it was a personal Gmail until 2026-08-06). Changing
  the default only takes effect on the next deploy, and the SNS email subscription it creates has to
  be confirmed from the mailbox before AWS will send to it.
- `monthlyBudgetLimit` — the monthly USD cap (default `90`). The forecast, actual and siren
  notifications are derived from it; the $30 and $70 figures are **not** — those are dollars chosen
  against this account's fixed floor, so an account with a different floor edits them in
  `infra/lib/infra-stack.ts` rather than expecting a lower cap to scale them down.

> **Troubleshooting: `cdk deploy` fails on `MonthlyCostGuardrail` with "A budget or resource with
> the same name but a different internalId already exists."** `Budget` (the nested object holding
> `budgetLimit`) is a Replacement-only property of `AWS::Budgets::Budget`, so changing
> `monthlyBudgetLimit` makes CloudFormation create a new budget resource before deleting the old
> one. Budgets enforces one name per account; a stack that pins a fixed `budgetName` collides on
> that create, because the old resource with the same name hasn't been deleted yet. The stack no
> longer sets `budgetName` for this reason (its name is AWS-assigned per create, so a replacement
> never collides with what it's replacing) — if you still hit this error, it means an orphaned
> budget from before that fix, or from a stack that failed mid-rollback, is sitting in the account
> outside this stack's tracking:
> 1. `aws budgets describe-budgets --account-id <ACCOUNT_ID> --query 'Budgets[].BudgetName'` to
>    find it.
> 2. Confirm it isn't one you want to keep, then `aws budgets delete-budget --account-id
>    <ACCOUNT_ID> --budget-name <NAME>`.
> 3. Retry `pnpm infra:deploy`.
>
> **The same mechanism reds `cdk synth + diff` on the pull request**, because the replacement is a
> `WILL_REPLACE` and `.github/workflows/infra.yml` fails the job on any destructive change. That
> workflow therefore allows exactly one resource type, `AWS::Budgets::Budget`, and nothing else: a
> budget holds no data — only the cap and the five notifications, which the replacement carries over
> verbatim — and there is no non-destructive way to change either. A replacement of a bucket, a
> secret, an IAM user or the distribution still fails the check.

The Budgets half needs no account-level setup — unlike a CloudWatch billing alarm on
`EstimatedCharges`, it doesn't need the "Receive Billing Alerts" console toggle enabled first. **Cost
Anomaly Detection does**: it depends on Cost Explorer, which is a one-time console opt-in with no
API, and reports nothing until it has accumulated spend history. That is a prerequisite in
[manual-actions.md](manual-actions.md), not something the stack handles.

**What this account costs when idle** (the Route 53 uptime check adds $2.75 when it is turned on), read off the August and early-September bills rather than
estimated from the stack, less the Business Support+ line ($25) that went away on 2026-11-02:

| Line | $/month |
| --- | ---: |
| S3, across the four buckets | 12.00 |
| CloudWatch metrics and alarms past the always-free ten ([cloudwatch-observability-runbook.md](cloudwatch-observability-runbook.md)) | 2.50 |
| Secrets Manager, three secrets ([§10](#10-the-credentials-secret), plus the database dump's URL) | 1.20 |
| Tax | 0.10 |
| **Floor** | **15.80** |

That is cost which exists whether or not anyone uses DiveDay. Everything else here is per-use. The
whole bill across every provider, and what moving a service would and would not save, is in
[cost-guardrails-runbook.md](cost-guardrails-runbook.md)'s "Where the money actually goes".

**$15.80 is the floor**, with the support fee gone since the drop to Basic on 2026-11-02. The
`monthlyBudgetLimit` default of `90` is unchanged, and the $30 notification is the floor plus about $14. The cap was `5` until 2026-08-12 and `30` until
2026-09-10; each raise happened because the floor had grown into the thresholds and they had begun
firing every month on cost that never changes. If you add fixed cost, move the figures with it and
update this table — that is the whole maintenance contract of this guardrail.

**Treat the S3 line as a finding, not a baseline.** $12/month is four times what this runbook used
to claim the entire AWS floor was, on an account carrying no production traffic, and no one has yet
attributed it to a bucket. It is the largest thing here that a one-line change might remove
(issue #1651).

---

## 7. SES email-provider infra

SES is the app's sole email provider in code (ADR
[20260803-ses-sole-email-provider](../architecture/decisions/20260803-ses-sole-email-provider.md),
superseding [20260802-ses-adapter-and-webhook](../architecture/decisions/20260802-ses-adapter-and-webhook.md)'s
opt-in flag and [20260802-ses-email-transition-prep](../architecture/decisions/20260802-ses-email-transition-prep.md)'s
original "prep ahead of a possible Resend swap" framing — Resend has been removed entirely). The
AWS-side infra below is still a manual multi-step cutover before real sending works; this section is
the "how to actually use it" reference. See [docs/engineering/ses-email-runbook.md](ses-email-runbook.md)
for the day-to-day operational guide.

**Where:** `us-east-1` (`SES_REGION`), in the `diveday-email` stack
([infra/lib/email-stack.ts](../../infra/lib/email-stack.ts)) — everything in the first four bullets
below. The sender identity and its key are in `diveday-infra` with the rest of IAM. Every `aws ses*`
command against this setup needs `--region us-east-1`; a call to the wrong region reports that the
identity does not exist rather than that the region is wrong.

**What's provisioned now (AWS side):**
- An `ses.EmailIdentity` for `sesEmailDomain` (context value, default `ses.dive.day`).
- Easy DKIM signing (SES's default) — the `SesDkimRecords` output has the three CNAME records to add
  to DNS.
- A custom MAIL FROM domain, `sesMailFromDomain` (context value, default `mail.ses.dive.day`) —
  the envelope sender, which AWS requires be a *different* subdomain from the one you send from.
  The `SesMailFromRecords` output has the MX and TXT records to add. `BehaviorOnMxFailure` is
  `USE_DEFAULT_VALUE`, so a missing record costs SPF alignment rather than the send. See
  [the runbook](ses-email-runbook.md#the-custom-mail-from-domain).
- An `ses.ConfigurationSet` (with `optimizedSharedDelivery` enabled, `engagementMetrics` deliberately
  left off — see the no-opens/no-clicks privacy stance in the runbook) wired to a new SNS topic
  (`SesEventNotificationsTopicArn` output) for bounce/complaint/delivery events.
- A `diveday-ses-sender` IAM user (in `diveday-infra` — IAM is global), scoped to
  `ses:SendEmail`/`ses:SendRawEmail` on just this identity and its configuration set, by ARNs that
  name `SES_REGION`. Its access key is minted by the deploy and delivered in the credentials
  secret ([§10](#10-the-credentials-secret)) as `SES_AWS_ACCESS_KEY_ID` /
  `SES_AWS_SECRET_ACCESS_KEY` — never store it in the repo.

**What's written now (app side):** an SES adapter (`sesNotificationProvider` /
`notificationProviderFromEnvironment` in `src/lib/messages/notifications/index.ts`, using
`@aws-sdk/client-sesv2`) and `/api/webhooks/ses` (verifying SNS message signatures by hand in
`src/features/messages/sns-webhook/rules.ts`, translating SES events in `src/features/messages/email-events/rules.ts`).
The code path is live and unconditional; it just has nothing to send through until the AWS-side steps
below are done — until then, missing/invalid credentials mean every send resolves to
`not_configured`. Relevant env vars:

| Variable | Purpose |
| --- | --- |
| `SES_AWS_REGION` / `SES_AWS_ACCESS_KEY_ID` / `SES_AWS_SECRET_ACCESS_KEY` | The `diveday-ses-sender` IAM user's own credentials — never the `cdk-deployer` or `reg-suit-bot` ones. The region is filled in from `SES_REGION`, not from wherever the stack was deployed. |
| `SES_FROM_EMAIL` | The sender address on `sesEmailDomain`. |
| `SES_SNS_TOPIC_ARN` | `SesEventNotificationsTopicArn`'s value — `/api/webhooks/ses` answers 503 without it, and rejects a correctly-signed message from any other topic. |

**What's still manual before real sending works** — each for a reason the stack can't remove:
1. Add the `SesDkimRecords` CNAME records to `ses.dive.day`'s DNS and wait for verification.
2. Add the `SesMailFromRecords` MX and TXT records to `mail.ses.dive.day`. **Exactly one MX
   record** — SES fails the MAIL FROM setup outright if the subdomain has several.
3. Request SES **production access** (an AWS Support case — CDK cannot do this) once ready to send
   beyond the sandbox's verified-recipients-only limit.
4. Copy the SES values out of the credentials secret into Vercel, and redeploy the app.

Why each one resists automation:

- **1 and 2 (DNS):** authoritative DNS for `dive.day` is **Vercel DNS, not Route53** — the domain is
  registered at Vercel and served by `ns1`/`ns2.vercel-dns.com`, so this stack has no hosted zone to
  write records into. Adding one would mean replicating the live mail records (Purelymail MX, DKIM,
  DMARC) and replacing Vercel's apex `ALIAS` with hardcoded anycast A records that Vercel owns and
  rotates — a standing outage risk in exchange for automating two records.
- **3 (production access):** a human-reviewed AWS Support case. No API.
- **4 (placing the values):** Vercel runs the app and CDK runs the infrastructure; neither deploy
  pipeline can write to the other, so the values cross by hand. *Minting* the key is no longer
  manual — see [§10](#10-the-credentials-secret) for why that changed.

**Subscribing the webhooks is no longer on this list** — see
[§9](#9-webhook-subscriptions) below.

Override either domain the same way as other context values:
```bash
pnpm infra:deploy --context sesEmailDomain=ses.example.com --context sesMailFromDomain=mail.ses.example.com
```

---

## 8. Backup bucket

`DatabaseBackupBucket` (§11 in the stack file) is the destination for the scheduled logical export of
production data. See
[ADR 20260802-backup-and-restore-posture](../architecture/decisions/20260802-backup-and-restore-posture.md)
for why it exists and
[backup-and-restore-runbook.md](backup-and-restore-runbook.md) for how it is written to and restored
from. This section is the infrastructure reference only.

**It is a separate bucket from `VisualRegressionBucket`, and must stay one.** That bucket is
`publicReadAccess: true`, `RemovalPolicy.DESTROY`, and expires objects after 7 days — every single
property is wrong for a backup. Do not consolidate them.

| Property | Value | Why |
| --- | --- | --- |
| Name | `backupBucketName` context value, default `diveday-backups` | Same override pattern as `bucketName`/`userName` |
| Versioning | On | An overwrite by a bad export never destroys the good one underneath |
| Public access | `BlockPublicAccess.BLOCK_ALL` | Bundles contain waiver and medical records |
| Encryption | SSE-S3, plus `enforceSSL` (a bucket policy denying non-TLS requests) | At rest and in transit |
| Removal policy | `RETAIN` | One of the two resources in this stack that must survive `cdk destroy` (the other is `DatabaseDumpBucket`, below). Deleting production backups should require a deliberate manual act |
| Lifecycle | One rule, about bundles: Infrequent Access at 30 days; Glacier **Instant** Retrieval at 90; non-current versions expire at 90 days; incomplete multipart uploads abort at 7 days. **Current versions never expire.** Nothing expires the `dumps/` prefix this bucket held until 2026-08-15 — those objects are abandoned deliberately (§2c of [backup-and-restore-runbook.md](backup-and-restore-runbook.md)) | Cost is managed by getting colder, not by deleting. Waiver retention is "indefinite" pending [H-20260730-evidence-retention-period-deletion](../product/human-decisions/README.md), so a lifecycle rule must never be what decides evidence has outlived its usefulness. Glacier *Instant*, not Flexible or Deep, because a restore happens during an incident and a multi-hour thaw would make the backup useless exactly when it is needed |
| Uploader | IAM user `diveday-backup-uploader`, `s3:PutObject` + `s3:AbortMultipartUpload` on `arnForObjects("exports/*")` and nothing else | Write-only, same least-privilege posture as `cdk-deployer` in §5. A leaked uploader credential can neither read a shop's exported waivers back out nor destroy an existing backup. The prefix is load-bearing rather than tidy: this key ships to **Vercel**, and until 2026-08-15 the grant was `arnForObjects("*")` on a bucket that also held the full-cluster database dump, so a leaked environment could overwrite it |

**The database dump lives in its own bucket** (`DatabaseDumpBucket` / `diveday-database-dumps`,
`dumpBucketName` context value) and has since 2026-08-15. It is also `RETAIN`, also `BLOCK_ALL`,
also SSE-S3 + `enforceSSL` — and otherwise the opposite of this one: **versioning off**, and a
single unprefixed lifecycle rule expiring everything at 35 days. The two artifacts share almost
nothing (see the comparison table in
[ADR 20260812-platform-database-dump](../architecture/decisions/20260812-platform-database-dump.md)):
the bundles deliberately exclude `user_accounts`, the dump is every password hash and every medical
answer, and it is the only artifact that can restore a login. Colocating them meant every grant on
this bucket had to be *remembered* to be prefix-scoped; the one that was not is the one that shipped
a credential to a third party. No principal holding Vercel-resident credentials has any grant on the
dump bucket at all. The dumps written into this bucket before the split were left where they were and
are part of no recovery plan; the restore procedure, the deploy-day step, and the manual command for
clearing that abandoned prefix are in
[backup-and-restore-runbook.md](backup-and-restore-runbook.md) §2c.

The uploader's access key is minted by the deploy and delivered in the credentials secret
([§10](#10-the-credentials-secret)), in its "Not .env values" section — because no destination for it
exists yet. `src/app/api/cron/backup-export/` reads no AWS credential, the runtime feature seals its
own per-shop credentials, and `.env.example` has no entry for it: the choice of runner is still a
`TODO(owner)` in [backup-and-restore-runbook.md](backup-and-restore-runbook.md). Leave the key in the
secret until that is decided.

Override the bucket name the same way as other context values:
```bash
pnpm infra:deploy --context backupBucketName=my-backup-bucket
```

> [!IMPORTANT]
> Because of `RemovalPolicy.RETAIN`, a `cdk destroy` leaves this bucket (and its contents) behind and
> a later `cdk deploy` will fail if it tries to re-create a bucket whose name is already taken. That
> is the intended trade: re-adopt the existing bucket by name rather than deleting it to make a
> deploy go green.

---

## 9. Webhook subscriptions

Two SNS topics carry delivery outcomes into the app, and the stack subscribes both — see
[ADR 20260803-webhook-subscriptions-in-cdk](../architecture/decisions/20260803-webhook-subscriptions-in-cdk.md)
for why this moved out of the runbooks. An unsubscribed topic is the failure nothing detects: every
hop either side of it reads healthy while no event ever arrives.

| Topic | Endpoint | Without it |
| --- | --- | --- |
| `diveday-ses-email-events` | `/api/webhooks/ses` | a bounced booking confirmation stays invisible |
| `diveday-sms-delivery-receipts` | `/api/webhooks/sms` | an undelivered SMS reads as sent |

Both are created on every deploy. Nothing to pass and nothing to remember — `webhookHost` defaults
to `https://www.dive.day` and only needs overriding for a preview or self-hosted origin:

```bash
pnpm infra:deploy --context webhookHost=https://staging.example.com
```

Use the **canonical** origin — `dive.day` 308-redirects to `www.dive.day`, and a redirect is not a
confirmation. Changing `webhookHost` later replaces the subscription rather than updating it
(`Endpoint` is replacement-on-update), so expect a fresh handshake and a brief window where events
are dropped.

### When a subscription won't confirm

A subscription is only real once the endpoint answers SNS's handshake, and both routes return `503`
until their `SES_SNS_TOPIC_ARN` / `SMS_SNS_TOPIC_ARN` env var is set. On a fresh environment the
stack therefore creates a subscription the app cannot yet confirm; SNS deletes it after 48 hours.

This is why `verify-webhook-subscriptions` is in [manual-actions.md](manual-actions.md). Check **both**
topics — an earlier version of the checklist named only the SES one, and told you a pending SMS
subscription was caused by a step that could not fix it:

```bash
aws sns list-subscriptions-by-topic --topic-arn <SesEventNotificationsTopicArn>
aws sns list-subscriptions-by-topic --topic-arn <SmsDeliveryReceiptsTopicArn>
```

`SubscriptionArn: PendingConfirmation` means the endpoint answered non-2xx — `SES_SNS_TOPIC_ARN` or
`SMS_SNS_TOPIC_ARN` is missing from the app. Set it, redeploy the app, confirm it stops 503ing:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://www.dive.day/api/webhooks/ses -d '{}'
```

then raise `SUBSCRIPTION_ROUND` in `infra/lib/stack/webhook-topic.ts` by one and deploy. Redeploying
alone won't fix it: CloudFormation still believes the old subscription exists. The round is part of
the endpoint, so raising it makes CloudFormation create a new subscription and drop the old one,
whether or not SNS still has it.

An empty list means SNS already deleted the subscription. The next deploy that edits it then fails
with `Subscription does not exist`; the same raise fixes that. If the failed deploy left the stack in
`UPDATE_ROLLBACK_FAILED`, finish the rollback first, naming each subscription the stack lists as
`UPDATE_FAILED`:

```bash
aws cloudformation continue-update-rollback --region us-east-1 --stack-name diveday-email --resources-to-skip <LogicalId> <LogicalId>
aws cloudformation wait stack-rollback-complete --region us-east-1 --stack-name diveday-email
```

---

## 10. The credentials secret

Every one of this stack's eight IAM users gets an access key minted by CloudFormation, and all eight
are delivered through **one** Secrets Manager secret, `diveday/env`, whose value is
[`.env.example`](../../.env.example) with the values filled in. A second secret,
`diveday/app-secret-seed`, is generated once by CloudFormation using the AWS-managed
Secrets Manager KMS key. The first document contains that seed, and
`scripts/distribute-env.mjs` uses HKDF labels to derive separate, stable values for
`AUTH_SECRET`, `SECRET_ENCRYPTION_KEY`, and `CRON_SECRET` before any target file is written.
After every successful `pnpm infra:deploy`, the wrapper reads `diveday/env` and automatically writes
`.env.local`, `.env.vercel`, and `.env.github`: on a workstation using the local `diveday-admin`
profile, in CI using `GitHubActionsCdkDeployRole`'s own narrow, resource-scoped read on exactly that
one secret (ADR 20260811-ci-deploy-full-wizard) — the ambient OIDC-assumed credentials already used
for the deploy, no profile swap. Set `INFRA_ENV_SYNC_PROFILE=<profile-name>` when the administrator
profile has a different name. The post-deploy read uses `PRIMARY_REGION` if that profile has no
region configured -- never a literal, so it cannot outlive a region move.

**The resulting document supplies `.env.local` and named AWS CLI profiles.** `dotenv -c` loads the
app configuration through the usual local cascade; the helper leaves generic deployer credentials
blank there and the wizard can write them to `~/.aws/credentials`.

**Nothing merges.** Every key has exactly one producer, declared in
[`config/env-registry.mjs`](../../config/env-registry.mjs), and each target file is rendered from the
two sources that own values — this secret, and `.env.manual` — never from another target file (ADR
[20260812-env-provenance-registry](../architecture/decisions/20260812-env-provenance-registry.md)).
So:

- **`.env.manual` is the only file you edit.** It holds the values no system can mint: the Neon URL,
  the two Stripe secrets from 1Password, Meta's app credentials, the read-only usage tokens, and a
  couple of choices like `OPS_ALERT_EMAIL`. `pnpm env:manual` creates it, and on first run lifts
  those values out of a pre-split `.env.local` so nothing is re-pasted. `pnpm check:repo env` lists what
  is still blank and what each one switches off — every line may legitimately stay empty. The one
  exception is a Vercel production build: `scripts/vercel-build.mjs` runs `pnpm check:repo env` before
  the migrations, and it refuses the deploy when a registry row marked `requiredInProduction` (`SECRET_ENCRYPTION_KEY`
  today) is unset on the project, so provision those
  before the next production deploy.
- **`.env.local` is generated and overwritten on every deploy.** An edit there is lost; make it in
  `.env.manual`.
- **A value the stack mints has no local override**, and putting one in `.env.manual` is refused
  rather than ignored. This is what the design is for: the previous version merged the secret into
  `.env.local` and let the file win, so a credential typed in by hand was pinned there forever — and
  since `.env.vercel` was then rendered *from* `.env.local`, it rode into Vercel Production and left
  the deployed address lookup signing with an access key AWS had never issued.

| Destination | What to take |
| --- | --- |
| `.env.local` | Generated: app configuration, minted credentials, derived app secrets, and whatever `.env.manual` supplies. Do not edit. |
| `.env.manual` | The one file you fill in, from 1Password and the provider consoles. Never generated over. |
| `~/.aws/credentials` | Generated profiles, written only when the wizard prompt is accepted. Existing unrelated profiles stay intact; `diveday-admin` receives only its `PRIMARY_REGION` config entry because this stack never owns its credential. |
| Vercel | `.env.vercel`, then `node scripts/import-vercel-env.mjs .env.vercel production`. Rendered from the secret plus `.env.manual` — never from `.env.local` — so it excludes workstation/CI values and carries the Stripe secrets straight from 1Password. |
| GitHub Actions secrets | `.env.github`, then `gh secret set --env-file .env.github`. |
| `~/.aws/credentials`, Claude Code cloud env | The "Not .env values" section at the bottom. |

> [!WARNING]
> **Never put the `cdk-deployer` key in Vercel or any deployed environment.**
> It is delivered only in the named `diveday-deployer` AWS profile block. See [who can read it](#who-can-read-it) — it is administrator-
> equivalent on this account, the app has no use for it, and a Vercel environment variable is
> readable by every project member and reachable from any compromised dependency in the server
> bundle. It is the one key that yields all the others.

The credentials that do not belong in a dotenv file — `cdk-deployer`,
and the backup uploader — ride at the bottom in a commented section, each under the destination it
belongs to, so pasting the whole document into `.env.local` stays safe.

### Why the application section is `.env.example`

Because the application destination format should be the hand-off format. A bespoke JSON shape means
transcribing field by field and inventing a mapping from key names to variable names; `.env.example`
is already the shape of this project's app configuration. It is itself generated from
[`config/env-registry.mjs`](../../config/env-registry.mjs) — run
`node scripts/render-env-example.mjs --write` after adding a variable, and `pnpm check:repo env` fails if
the committed copy has drifted. The secret document is generated from that file at synth time, so:

- a variable renamed in `.env.example` renames itself in the secret on the next deploy;
- a value the stack claims to supply for a key `.env.example` no longer declares **fails the synth**
  rather than silently vanishing;
- a new `*_AWS_ACCESS_KEY_ID`-shaped variable added to `.env.example` and not filled by the stack
  fails `infra/lib/manual-actions.test.ts`.

The generic `cdk-deployer` credential is deliberately outside that application section, in a
commented `diveday-deployer` profile block. It is written to `~/.aws/credentials` by the wizard,
never copied to `.env.local`, and does not make `.env.example` an AWS-login template.

### Why the keys are minted by CloudFormation now

The previous posture was that every user minted its key out of band, because "`CfnAccessKey` would
put the secret in the CloudFormation template and stack state". That reasoning was half right and the
half that was wrong mattered:

- **The template does not expose it.** `cloudformation:GetTemplate` returns the unresolved
  `Fn::GetAtt`, at both `Original` and `Processed` stages. What leaked the `reg-suit-bot` key was
  publishing it as a **`CfnOutput`**, which `DescribeStacks` resolves. Outputs were the hole.
- **Minting by hand didn't avoid the secret**, it moved it into a terminal scrollback, once. Lose it
  and the only recovery is minting another and re-pasting it everywhere.
- **Rotation only becomes real when it is a deploy.** `AWS::IAM::AccessKey` has a `Serial` that may
  only ever be incremented; incrementing it makes CloudFormation replace the key create-then-delete,
  so the user is transiently at IAM's two-key ceiling and never below one working key.

```bash
pnpm infra:deploy --parameters CredentialSerial=2
```

**It is a CloudFormation parameter, not a `--context` value, and that distinction is the safety
property.** Context is per-invocation: with context, the deploy *after* a rotation — any unrelated
deploy, run without the flag — would synthesize `Serial: 1` again, replace all eight keys, and delete
the ones you just placed. Email and SMS would start failing on `InvalidClientTokenId` with nothing
connecting it to the deploy. CloudFormation remembers a parameter, and `cdk deploy` defaults
`--previous-parameters` to `true`, so omitting the flag is a no-op. Check the deployed value with:

```bash
aws cloudformation describe-stacks --stack-name diveday-infra --query "Stacks[0].Parameters"
```

One serial covers all eight. They leave in a single document and land in the same four places, so a
partial rotation saves little, and eight parameters would be eight more things to keep straight.

### Revoking the keys the stack did not create

**IAM allows two access keys per user — hard, not adjustable.** Seven of these eight identities had
their keys made by hand before this stack minted any, and CloudFormation neither knows about those
nor deletes them. The deploy that adds a managed key therefore leaves each such user at the ceiling,
and the *next* rotation would call `CreateAccessKey` against a full user and fail with
`LimitExceeded` — on the day someone is rotating because something leaked. Nothing surfaces it in the
meantime: the deploy that creates the second key succeeds.

The stack revokes them itself (§13 in the stack file), rather than leaving it as a step to remember —
the whole hazard is that nobody knows it is armed. It is also what makes "revoke and re-create" a
usable answer to any exposure, instead of a procedure whose first attempt fails.

Two properties make it safe to automate:

- **It never touches a user holding fewer than two keys**, so it cannot leave an identity with none.
  Nothing to do is the steady state, and the `RetiredAccessKeys` output reads `none`.
- **It keeps the newest and deletes the rest.** CloudFormation created its key seconds earlier and
  the resource depends on all eight, so the newest is always the managed one.

It is deliberately **not** re-run on rotation: its properties name the users, not the key ids, so
bumping `CredentialSerial` does not re-invoke it. If it did, it would delete the outgoing key during
the same update in which CloudFormation is already deleting it — a race with the stack's own cleanup,
for no gain, because after one run every user holds exactly one key and rotation has the room it
needs natively.

> [!IMPORTANT]
> **Your current `cdk-deployer` key is one of the keys this revokes.** The deploy itself finishes —
> it runs under an assumed bootstrap role, not that key — but the next `pnpm infra:deploy` will fail
> until you paste the new deployer credentials out of the secret. Read them with the administrator
> profile, which is unaffected. If the deploy rolls back after the revocation, the deployer may be
> left with no key at all; the admin profile is the way back in.

The trade accepted in exchange: removing a key's construct from the stack now *deletes that key*,
breaking anything still holding it, where a hand-minted key would have survived untouched. That is
the correct default — a credential this stack no longer describes should stop working — but it is a
sharp edge worth knowing before deleting a user.

### Rotating the secret-sealing key

`SECRET_ENCRYPTION_KEY` seals every staffer's two-factor secret and HMACs their recovery codes, so a key swapped in
one step **locks out every account that turned on two-factor**: sign-in demands the second factor and
nothing can check it. It also seals WhatsApp tokens, connector credentials, backup destinations,
reusable waiver links and queued notifications, which degrade instead. The app therefore reads two
keys (`src/lib/platform/secret-box.ts`): `SECRET_ENCRYPTION_KEY` seals and opens, and
`SECRET_ENCRYPTION_KEY_PREVIOUS` only opens.

1. Copy the current `SECRET_ENCRYPTION_KEY` out of `.env.local` into `.env.manual` as
   `SECRET_ENCRYPTION_KEY_PREVIOUS`.
2. Rotate the seed (`diveday/app-secret-seed`), run `pnpm infra:deploy`, then import `.env.vercel`
   as the table above says. The seed also derives `AUTH_SECRET` and `CRON_SECRET`, which rotate with
   it.
3. From then on every value is sealed under the new key when it is next written. A two-factor secret
   is re-sealed at the account's next sign-in; recovery codes issued before the rotation stay hashed
   under the old key and keep working while it is set.
4. Remove `SECRET_ENCRYPTION_KEY_PREVIOUS` only when every two-factor account has signed in since the
   rotation and replaced its old recovery codes (turn two-factor off and on again), and every shop has
   reconnected WhatsApp and its connectors and re-saved its backup destination. Whatever is still
   sealed under the old key stops opening at that moment. Each `account_security` row records the
   fingerprint of the key that sealed its secret and of the key that hashed its recovery codes, so
   the accounts still depending on the old key can be listed. Take the new key's fingerprint
   (`printf %s "$SECRET_ENCRYPTION_KEY" | base64 -d | sha256sum | cut -c1-16`) and run:

   ```sql
   select user_account_id from account_security where totp_enabled_at is not null and (totp_secret_key_id is distinct from '<fingerprint>' or (jsonb_array_length(recovery_code_hashes) > 0 and recovery_codes_key_id is distinct from '<fingerprint>'));
   ```

   An empty result means no staffer is locked out by removing the key. A row with a null fingerprint
   predates the column: treat it as still on the old key until it signs in or re-enrols.
5. To remove it, delete the line from `.env.manual` and redeploy, which drops it from `.env.local`.
   The Vercel import only uploads values that changed and never deletes one, so also run
   `vercel env rm SECRET_ENCRYPTION_KEY_PREVIOUS --environment production` (and for any preview environment that
   has it); until then the deployment still holds the old key.

A malformed `SECRET_ENCRYPTION_KEY_PREVIOUS` is reported as an invalid key, as a malformed current key
is: it would otherwise quietly fail everything it was set to open.

A well-formed wrong key is caught by the deploy instead (issue #2999). After `db:migrate`, a production build runs `scripts/check-sealing-keys.ts`, which trial-opens every enabled two-factor secret and compares each recovery-code fingerprint with the pair. If any account would be locked out, the build fails before it serves, naming the variables and a count of accounts, never a value: a rotation that did not move the old key to `SECRET_ENCRYPTION_KEY_PREVIOUS`, a wrong `SECRET_ENCRYPTION_KEY_PREVIOUS`, or step 5 taken while the step 4 query still returns rows. The previous deployment keeps serving. There is no bypass flag, because each account it counts is locked out at its next sign-in. Recover one of two ways: set `SECRET_ENCRYPTION_KEY_PREVIOUS` to the old key and redeploy, or, to retire that key anyway, have those accounts turn two-factor off and on again (or reset it for them) and then redeploy. It also trial-opens the oldest stored WhatsApp token, connector credential envelope and backup destination key (issue #3022), and names a kind that does not open (never a shop), with the same two ways back (the second is having those shops reconnect the integration). One value per kind is a sample: a passing deploy does not mean every sealed value opens, and the other sealed values (capability tokens, notification payloads, fly-safe recipients) are not checked.

### Why two secrets, not ten

Secrets Manager bills $0.40 per secret per month and has no free tier. Eight credential secrets plus
three app-secret secrets would be $4.40 of fixed monthly cost — against the $5 budget this section
was written for that was permanent noise in the 50% and 80% notifications, and against today's $90
cap and $15.80 floor
([ADR 20260802-aws-cost-guardrails](../architecture/decisions/20260802-aws-cost-guardrails.md), as
amended 2026-08-12 and 2026-09-10) it is affordable but still eleven documents to keep straight. Two secrets cost $0.80:
one hand-off document and one stable root from which HKDF derives three independent app values. What
that costs is granularity: whoever can read the hand-off document reads all of it, a distinction that
is theoretical on this single-operator account.

### Who can read it

**Exactly one additional principal is granted read** — `GitHubActionsCdkDeployRole`, scoped to this
secret's own ARN and nothing else (ADR 20260811-ci-deploy-full-wizard) — and it is worth being exact
about what that buys, because the comfortable version of this sentence is wrong.

**`cdk-deployer` is not bounded, and it would be dishonest to say otherwise.** It can assume
`cdk-<qualifier>-deploy-role`; that role passes a CloudFormation execution role; and a plain
`cdk bootstrap` — which is what `pnpm infra:bootstrap` runs — leaves that execution role at
`AdministratorAccess`, because `--cloudformation-execution-policies` defaults to empty and the
bootstrap template's own default applies. So a holder of the deployer key can deploy a one-resource
stack that reads this secret. Withholding `grantRead` costs them a step, not the capability.

Two consequences follow, and both are load-bearing:

- **The deployer key is the one that yields all the others.** That is why it is marked
  workstation-only in the document and in [`.env.example`](../../.env.example), and why it must never
  reach Vercel or CI.
- **If you want it actually bounded, that happens at bootstrap**, with scoped
  `--cloudformation-execution-policies`. It is a manual action, noted on the `cdk-bootstrap` entry in
  [manual-actions.md](manual-actions.md), and it is not done today.

Read the secret with the administrator profile, or in the console signed in as the account owner. It
is a hand-off point for a human, so a human's credential is the one that opens it — and, once that
same human has approved the `infra-deploy` GitHub Environment for a specific CI run, the one CI
identity that reaches this secret at all reads only this one document, never anything else in the
account.

> [!NOTE]
> Nothing reads this secret at runtime. The app never calls Secrets Manager; it reads environment
> variables that a person put there. The IAM keys are the system of record and this is a copy of them
> for you to move — which is also why the secret carries `RemovalPolicy.DESTROY`: once the stack is
> gone its users and keys are gone too, and a retained document of dead credentials that still looks
> live is worse than no document. CloudFormation deletes secrets with `ForceDeleteWithoutRecovery`,
> so there is no 7–30 day window blocking a redeploy under the same name.

---

## 11. Visual Regression Bucket Pruner

Visual regression testing (`reg-suit`) publishes captured screenshots and diff reports to `diveday-vrt`
under top-level commit SHA prefixes. Capture images live under
`<commit>/snapshots/<version>/{actual,expected,diff}`; the root `out.json` names the version and is
published only after its assets are complete. A same-SHA retry can therefore publish a new capture
version without exposing a partial report. A baseline is read from the bucket by its commit and
version, and only the images whose capture hash differs from main's `actualBlobs` are fetched
(ADR 20260826-prune-visual-bucket, 2026-11-05 hash amendment); no Actions cache holds it.
The whole-prefix pruner can race a same-SHA retry for an old, non-retained prefix; #3326 tracks the
remaining coordination work.

### Schedule and Behavior

An EventBridge Scheduler schedule (`diveday-visual-bucket-pruner`) invokes the Lambda function
`diveday-visual-bucket-pruner` every six hours (it was nightly at 04:00 UTC until 2026-09-10):
1. Pages the GitHub API for recent commits on `main`, 100 at a time, until what it has reaches past both floors in step 3 (`MAX_CANDIDATE_PAGES = 4`).
2. Reduces that list to `main`'s own tips by walking first-parent links, because a pull request's baseline is its fork point and a fork point is a main tip. Four of every five rows in the list is a pull-request head commit, and counting those as baselines is what issue #1662 was.
3. Preserves every one of those tips that has a published snapshot report (`out.json`) in S3, newest first, until both floors are satisfied: at least `KEEP_MAIN_BASELINES = 10` of them, and none left inside `KEEP_MAIN_BASELINE_AGE_MS = 72h`. The count is what survives a quiet month; the age window is what covers a branch cut yesterday. The measured distribution both were sized from is the 2026-09-12 amendment to ADR 20260826-prune-visual-bucket.
4. Deletes all objects in stale snapshot prefixes in 1000-object batches — stale meaning "not one of those baselines, and published more than a day ago" (`MIN_PRUNE_AGE_MS`, one day since 2026-09-08; the floor exists for a stacked pull request's lower layer, which is on no branch the walk can enumerate).
5. Emits structured JSON summary metrics to CloudWatch Logs (`/aws/lambda/diveday-visual-bucket-pruner`).

### Manual Invocation

Run the pruner manually via AWS CLI:
```bash
aws lambda invoke --function-name diveday-visual-bucket-pruner /dev/stdout
```

Run locally via CLI tool (dry-run or real):
```bash
# Dry run: see what would be deleted without deleting
pnpm visual:prune --dry-run

# Execute pruning:
pnpm visual:prune

# One-off aggressive purge: keep only the newest main baseline that has a snapshot,
# and let any prefix older than the 30-minute publication grace go.
pnpm visual:prune --dry-run --keep-baselines 1 --keep-age-hours 0 --min-age-hours 0
```

`--keep-baselines`, `--keep-age-hours` and `--min-age-hours` override the count, age window and prune floor above for that run only; the scheduled Lambda keeps the defaults. Open branches lose their baselines under the aggressive form, so their next push re-uploads the full set.

The S3 lifecycle backstop (60 days) is a CDK context value: deploy with
`-c visualSnapshotExpiryDays=<n>` to change it.

---

## 12. The media domain

Public media — course photos, dive-site images, shop heroes and logos, recap pictures — is read
through a CloudFront distribution, not from the bucket, which blocks all public access and answers
403 to everyone (`infra/lib/infra-stack.ts` S11b, ADR-adjacent reasoning at AWS-8 in
[../architecture/aws-migration-dossier.md](../architecture/aws-migration-dossier.md)). Two context
values shape it.

### `cloudfrontVerified`

Whether this AWS account has cleared CloudFront's anti-abuse gate on `CreateDistribution`. `false`
ships the bucket and the uploader alone and every photo 403s; `true` builds the distribution. This
account cleared the gate on 2026-09-03 and the committed value is `true`. The manual action is
`cloudfront-account-verification` in [manual-actions.md](manual-actions.md).

### `mediaDomainName` and `mediaCertificateArn`

Optional. Unset, the distribution answers on the `d111111abcdef8.cloudfront.net` domain AWS assigns
it, and `MEDIA_PUBLIC_URL_BASE` is that domain. Set, it also answers on a name DiveDay owns —
`media.dive.day` — and `MEDIA_PUBLIC_URL_BASE` becomes that instead.

**What the alias buys, and it is not branding.** Every media URL this app writes is stored
*absolute*, in the row that owns the photo. `d111111abcdef8.cloudfront.net` is an identifier for one
distribution, not a name we control: a stack recreated after a `cdk destroy`, moved to another
account, or migrated to another region gets a different one, and on that day every course photo,
dive-site image, shop logo and recap picture ever written breaks at once. Worse than breaks — those
rows also stop matching `managedStorageOrigins` (`src/lib/platform/blob-host.ts`), which is what gates
media deletion and the public-page ingest allowlist. A CNAME is the one thing that makes the stored
URL outlive the distribution behind it. [region-migration.md](region-migration.md) already lists
`MEDIA_PUBLIC_URL_BASE` among the values a region move changes; this is how it stops being one.

**What it costs.** Nothing. CloudFront does not bill for alternate domain names, and an ACM
certificate used by CloudFront is free. The cost is the one-time setup below and a name to keep.

**Both or neither.** CloudFront will not accept an alias without a certificate covering it, so a
half-set pair throws at synth rather than deploying a distribution that answers every request with a
TLS error while looking successful.

**Why the certificate is imported by ARN rather than created here.** A certificate for CloudFront
must be in **us-east-1**, whatever region the stack is in. `PRIMARY_REGION` is us-east-1 today, but
it is a constant meant to be able to move, and a certificate this stack created would pin it. `GlobalStack` is in us-east-1 for good,
but `infra/lib/stack-config.ts` joins the three stacks by nothing at synth on purpose, and a
CDK-created certificate would not help regardless: authoritative DNS for `dive.day` is Vercel, so
validation is a record a human pastes there, and CloudFormation would sit on the deploy for hours
waiting for it.

The procedure, including the order to do it in, is the `media-domain-name` entry in the registry at
the bottom of `infra/lib/infra-stack.ts`. In short: request the certificate in us-east-1, paste its
validation CNAME into Vercel DNS, point `media` at the `MediaDistributionDomain` output **before**
deploying, then set both values in `cdk.json` in a pull request and deploy. Doing the CNAME after the
deploy costs a window in which every photo 404s, because the deploy is what flips
`MEDIA_PUBLIC_URL_BASE`.

### What the alias costs, and what pays for it

`cloudfront.net` is on the Public Suffix List, so `d111111abcdef8.cloudfront.net` is a different
*site* from `dive.day` and no cookie policy expressible anywhere could bridge the two.
`media.dive.day` is the same registrable domain. That trades a **structural** isolation for a
**configuration** one, and two things pay for it in the same change:

- **No cookie this app sets carries a `Domain` attribute**, so the session cookie is host-only and is
  never attached to an image request. That was previously true by accident; the `cookieScope` lint rule
  (`scripts/lint-rules/cookieScope.grit`) now refuses it, including the better-auth switches that would turn it on. The `__Secure-` prefix
  does not forbid a `Domain` — only `__Host-` does — so this is a guard rather than a property.
- **The media behaviours carry `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`.**
  `src/features/platform/security-headers.ts` is a Next `headers()` rule and reaches nothing CloudFront serves, and
  the behaviour previously used the AWS-managed CORS policy alone, which sets neither. Nothing
  attacker-controlled can be stored under the public prefixes — every object goes through
  `processImage`, which refuses anything outside the image content types and re-encodes to JPEG — but
  script executing on `media.dive.day` could set cookies on `.dive.day`, where script on
  `cloudfront.net` could not. Both headers are inert for an `<img>`. Both are set through the
  response headers policy's *security headers* config, never its custom headers: CloudFront rejects
  a security header set as a custom one, and the stack fails to create with `InvalidRequest`.

`Referrer-Policy: strict-origin-when-cross-origin` is defined in terms of *origin*, not site, so the
media host receives `https://dive.day` and nothing more either way; the capability routes that carry
photo URLs send `no-referrer` and are unaffected. `Strict-Transport-Security` already carries
`includeSubDomains`, so the alias inherits it.

> **The rows written before the switch keep their `cloudfront.net` URLs.** They keep loading — the
> AWS-assigned domain does not go away — but they stop being recognised as DiveDay's own storage,
> which gates deletion and the ingest allowlist. On a pre-pilot database that is the correct trade
> (`.claude/rules/db.md`'s H-20260815-no-legacy); it is also precisely the breakage this section exists to prevent
> happening later, when it would not be.

## 13. Scheduled routes (the cron dispatcher)

`config/crons.json` lists every `/api/cron/*` route by name with its UTC crontab; each route reads its monitor schedule from it, and the shop tick's interval is derived from it. The stack (S19b in `infra/lib/infra-stack.ts`) creates one EventBridge Scheduler schedule per entry, each invoking the `diveday-cron-dispatcher` Lambda with `{ "path": "/api/cron/<route>" }`. The Lambda reads `diveday/cron-secret` (the only secret it can read; not the app secret seed) and GETs the route over https with it as the bearer token. The same value reaches Vercel as `CRON_SECRET` through the credentials document. `vercel.json` holds no crons.

- **Add or change a schedule**: edit `config/crons.json`, then deploy the stack. Nothing else restates a schedule.
- **A pass did not run**: the `diveday-cron-dispatcher-errors` alarm names it; the Lambda log group `/aws/lambda/diveday-cron-dispatcher` has the path and the status. Nothing retries (the schedule and the function's async config both allow zero), so a route that half-ran never runs again on a timer.
- **Run one by hand**: `aws lambda invoke --function-name diveday-cron-dispatcher --payload '{"path":"/api/cron/usage"}' --cli-binary-format raw-in-base64-out /dev/stdout`.
- **Sentry**: set `SENTRY_CRON_MONITORS=diveday-shop-tick` in the app so the free plan's single Cron Monitor watches the shop tick.
- **Cutover**: deploy the stack, run `pnpm infra:deploy`'s env import so Vercel holds the new `CRON_SECRET` (until it does, the dispatcher's calls answer 401), then deploy the app, whose empty `vercel.json` crons turn Vercel's clock off. Between the stack and the app deploys both clocks run; do not do it near the top of an hour.
- **Rollback**: a Vercel Instant Rollback restores the old `vercel.json` crons, so every route runs twice (Vercel and AWS) until the next deploy. After a rollback, redeploy the app.
