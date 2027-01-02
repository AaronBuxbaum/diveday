# 20270102-deploy-to-aws-on-merge — A green main deploys itself to AWS

- **Status:** Accepted 2027-01-02 (Aaron Buxbaum asked for continuous deployment on AWS)
- **Date:** 2027-01-02
- **Amends:** [20260808-github-actions-cdk-diff-deploy](20260808-github-actions-cdk-diff-deploy.md)

## Context

Infrastructure merged to `main` reached AWS only when someone pressed Run workflow and approved it.
Merged alarms and schedules waited for weeks, and a Monday job existed to say so. The site is moving to
AWS ([#4219](https://github.com/AaronBuxbaum/diveday/issues/4219)), where a merge has to ship.

## Decision

- **`.github/workflows/aws-deploy.yml` deploys the infrastructure of each commit whose CI on `main` is
  green.** The merge is the approval. An older commit finishing late is skipped.
- **Two kinds of change still wait for a person**, found in a CloudFormation change set by
  `scripts/infra-held.mjs`: anything removed or replaced, and any change to the credentials document
  while Vercel serves the site from a copy of it. They open the "Infra on main is not deployed" issue,
  and the reviewed deploy in `infra.yml` applies them.
- **A third role, `GitHubActionsMainDeployRole`, may be assumed only by `main`'s own copy of that
  workflow.** AWS checks the workflow file and its ref (`job_workflow_ref`), which a pull request cannot
  forge. It can do what the reviewed role does, and reads one secret, the app's settings
  (20270102-app-goes-live-after-a-check).
- **A branch's diff can no longer write the files a deploy reads.** `cdk deploy` skips uploading a file
  whose name is already in its bucket, so a branch could have planted a template for the next deploy.
  The diff role now writes one folder of its own, and `scripts/infra-changes.mjs` makes the change set
  from there.
- **The repository variable `AWS_MAIN_DEPLOY_ROLE_ARN` is the switch.** The first reviewed deploy makes the
  role and sets it. Deleting the variable turns this off.

## Alternatives considered

- **A GitHub environment with no reviewer.** Its "main only" rule is a setting no test reads, and GitHub
  creates a missing environment with no rules at all.
- **Deploying removals too.** A deleted bucket or key does not come back with a revert.
- **AWS CodePipeline.** A second CI system that cannot see whether CI passed.

## Consequences

Whoever can merge to `main` can change the AWS account. That was already so for the database, which
every merge migrates. CloudFormation undoes an update that fails.

A new key that AWS makes still needs one reviewed deploy, until the app runs on AWS and reads it there.
