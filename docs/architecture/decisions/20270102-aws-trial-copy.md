# 20270102-aws-trial-copy — Measure pay-per-request AWS on a private copy before hosting moves

- **Status:** Accepted 2027-01-02 (Aaron Buxbaum approved a private trial copy, deleted afterwards)
- **Date:** 2027-01-02

## Context

Hosting is to move from Vercel to pay-per-request AWS
([#4219](https://github.com/AaronBuxbaum/diveday/issues/4219)). Four things cannot be learned from a
local build: how long the first page takes after a quiet spell, how far Neon feels from Lambda,
whether two instances show the same fresh page, and the real bill.

## Decision

- **One throwaway stack, `DiveDayTrial`** (`infra/lib/web-stack.ts`), built by `infra/bin/trial.ts`
  and not by the production CDK app. `.github/workflows/aws-trial.yml` creates and deletes it, each
  behind the `infra-deploy` approval. It reads no production secret, database or domain.
- **The app runs as one Lambda Web Function.** An instance serves many requests at once, CPU is paid
  only while it works, and it stops when nobody visits.
- **OpenNext packages it** (`@opennextjs/aws`, a build tool, in `open-next.config.ts`). Page files and the page
  cache are in S3, cache tags in DynamoDB, and page refreshes queue in SQS.
- **CloudFront is the only door.** The function refuses any request CloudFront did not sign. A key,
  opened once as `/?key=`, keeps strangers out.
- **CloudFront caches files, never pages.** Freshness is then the app's own and can be measured.
- **The workflow measures the copy itself** (`e2e/trial/measure.ts`), after each deploy or on request, because
  only GitHub holds the access key. It records no trace or screenshot, since its output is public.
- **Live roll call goes through AppSync Events**
  ([20270102-live-channel-appsync](20270102-live-channel-appsync.md)).

## Alternatives considered

- **An always-on container** — simpler, $45 to $65 a month, and the fallback if the first page is too
  slow or Web Functions disappoint.
- **Classic Lambda** — one request per instance: more cold starts and more database connections.
- **The trial inside the production CDK app** — every production deploy and weekly drift check would
  then include it.

## Consequences

The trial should cost under $20 a month and nothing once deleted. It sends no email, texts or error
reports: those need keys it is not given.

Unproven until it runs: whether an instance that lives for hours renews its role's credentials. OpenNext's cache
reads them from the environment, so an hours-long run is one of the checks.

**Revisit** when the measurements are in. This record is then replaced by the hosting decision, or
the workflow, stack and package are deleted.
