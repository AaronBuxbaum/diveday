# 20270102-app-goes-live-after-a-check — On AWS, a new version is tried where no visitor is, then gets the visitors

- **Status:** Accepted 2027-01-02 (Aaron Buxbaum asked for continuous deployment on AWS)
- **Date:** 2027-01-02
- **Builds on:** [20270102-deploy-to-aws-on-merge](20270102-deploy-to-aws-on-merge.md),
  [20270102-aws-trial-copy](20270102-aws-trial-copy.md)

## Context

Vercel builds every merge, migrates the database, and moves the domain to the new version. AWS has to do
the same before the site can move ([#4219](https://github.com/AaronBuxbaum/diveday/issues/4219)).

## Decision

- **`aws-deploy.yml` has an app job**, after the infrastructure job, for the same green commit. It runs
  `scripts/prepare-production.mjs`, which Vercel's build runs too, then builds and deploys `DiveDayWeb`.
- **The app has two endpoints.** A deploy moves the first to the new version. CloudFront, and so every
  visitor, uses the second, which stays where it was.
- **The new version must answer before it gets visitors**: its own commit, the home page, and a status page
  that reached the database. Then `aws-app.mjs promote` moves the second endpoint. A failed check leaves
  visitors where they were and opens an issue. `manifest-sw.js` and `embed.js` have fixed addresses, so each
  version keeps its own copy and visitors get the copy of the version they are on.
- **Undo is one run with `undo` ticked.** It builds nothing: old versions are kept, each with the settings it
  was released with.
- **The app's settings are one secret, `diveday/app-settings`**, filled by a person with
  `scripts/fill-app-settings.mjs`. They are too long for a function's environment, so `infra/web/boot.mjs`
  reads them as the function starts. The deploying role reads that secret alone, which holds no deployer key
  and no seed: what Vercel's build holds today.
- **`AWS_APP_DEPLOY` is the switch, off until Aaron turns it on.** Vercel keeps serving dive.day either way.
- `@aws-sdk/client-secrets-manager` is a build tool here, bundled into that one file.

## Alternatives considered

- **CodeDeploy's gradual shift.** It supports classic Lambda functions, not Web Functions, and a small share
  of almost no visitors proves nothing.
- **Building the settings from `diveday/env` in the workflow.** That document also holds the deployer key and
  the seed, and a run with no reviewer would read both.

## Consequences

- While both hosts deploy, both migrate the same database. Vercel's build starts at the merge and AWS waits
  for CI, so the second finds nothing to do.
- GitHub's logs are public and Postgres quotes the row that stops a migration, so there a failed migration
  prints only its code, table and constraint.
- The very first version is live before its check, so release once before the domain moves.
- A held infrastructure change does not hold the app, as on Vercel.
- An undo does not undo a migration, as on Vercel (`.claude/rules/db.md`, expand and contract).
- Undo goes back one version, once; to go further, or after a deploy that finished meanwhile, run the workflow
  with an older commit. After an undo the next green merge goes live again. Turn the switch off to hold it.
- The secret costs about $0.40 a month.
