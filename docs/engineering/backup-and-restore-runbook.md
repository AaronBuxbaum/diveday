# Backup and restore runbook

How DiveDay's production data is protected and how it comes back. Three DiveDay-side layers:

1. **Neon's own point-in-time recovery** over the Postgres project provisioned by Vercel's Marketplace
   integration ([ADR 20260718-vercel-neon-hosting](../architecture/decisions/20260718-vercel-neon-hosting.md)).
   §1.
2. **A scheduled logical export** built on the existing per-shop export seam
   (`loadShopExportBundleInput` in `src/db/export/index.ts` → `buildExportBundle` → `zipExportBundle` in
   `src/lib/records/export.ts`) written to the private, versioned `DatabaseBackupBucket` in
   `infra/lib/infra-stack.ts` §11. §2. The reasoning for both of the above is
   [ADR 20260802-backup-and-restore-posture](../architecture/decisions/20260802-backup-and-restore-posture.md).
3. **A weekly full-cluster `pg_dump`** into its own bucket (`diveday-database-dumps`) under `dumps/`,
   shipped 2026-08-12
   ([ADR 20260812-platform-database-dump](../architecture/decisions/20260812-platform-database-dump.md)).
   §2c. It exists because the export bundles cannot carry credentials, so layer 2 alone restores a
   platform nobody can sign in to. It shared layer 2's bucket until 2026-08-15; the dumps written
   before that were **abandoned in place, not migrated** — a restore looks in one bucket only, and
   §2c's "the abandoned prefix" note says why.

A third, complementary layer shipped 2026-08-04 (§2's own scheduler followed on 2026-08-12): the
**shop-owned weekly backup** (§2b below) — the same export bundle, delivered by cron to a bucket
each shop configures under its own credentials. It is a per-shop product feature for
vendor-independence ("your data is yours" even if DiveDay disappears), not a substitute for either
DiveDay-side layer: it covers only shops that configured a destination, and it inherits every gap
of the export bundle stated in §2.

This exists because the highest-value rows are the ones we can least re-create.
`waiver_records` is legal evidence and its working retention default is "indefinite"
([H-20260730-evidence-retention-period-deletion](../product/human-decisions/README.md)) — a database we cannot restore is a shop's liability
history we cannot produce.

## What holds production state

| Store | What's in it | Primary recovery | Secondary copy |
| --- | --- | --- | --- |
| Neon Postgres (`aws-us-east-1`) | Everything in `src/db/schema/` — bookings, waivers, medical answers, orders, accounts | Neon PITR (branch from timestamp) | The weekly full-cluster dump in `diveday-database-dumps` (§2c — the only copy that carries accounts and tokens), plus the per-shop export bundles in `diveday-backups` under `exports/` |
| AWS S3 Media Bucket (`diveday-media`) | Recap photos, course/dive-site media, shop logos, imported waiver source documents | S3-managed storage; versioned with 30-day noncurrent recovery after deployment; stack deletion retains the bucket | The `photos/` directory inside each export bundle (see the gap below) |
| Vercel project env vars | `DATABASE_URL`, `AUTH_SECRET`, `CRON_SECRET`, `SECRET_ENCRYPTION_KEY`, Stripe/AWS keys | Not backed up by design — secrets never enter the repo | Owner's password manager — **Aaron, first run with an agent** (§2's secrets note, §4's checklist) |

## 1. Neon point-in-time recovery

> **2026-08-12 — the owner's answer: the window is short, and not long enough to rely on.** That is
> the decision-relevant half of this question and it has been acted on: it is what moved the
> full-cluster `pg_dump` (§2c) from "the obvious next increment" to shipped, on the reasoning in
> [ADR 20260812-platform-database-dump](../architecture/decisions/20260812-platform-database-dump.md).
> Read the first row of the table below as the operative one.
>
> **Aaron, first run with an agent** (§4's first-run checklist, step 1) — **still record the exact
> number.** Neon console → the DiveDay project →
> **Settings → Storage** (labelled *History retention* / *Restore window*). Write the days here, next
> to the plan name, and the date you checked it. **Do not guess it** — every procedure below is scoped
> by it, and a wrong value in a runbook is worse than an absent one because it will be trusted during
> an incident. What the exact figure changes now is narrow but real: whether §2c is day-to-day recovery
> (hours) or vendor-independence insurance (7+ days), and therefore whether its weekly cadence is
> right.

The plausible values and what each one means for the procedures below:

| If the window is | What it means operationally |
| --- | --- |
| ~6 hours to 1 day (typical free-tier default) | Only same-shift mistakes are recoverable from Neon. Anything noticed the next morning must come from the export bundles, which means accepting the export's known gaps. The quarterly restore test below becomes the primary evidence that recovery works at all, and increasing the window (a plan or setting change) should be raised as a cost/risk decision. |
| ~7 days (common paid-plan default) | Covers "we noticed on Monday what broke on Friday", which is the realistic detection latency for a solo-operator product. Export bundles become genuinely secondary. |
| 30 days or more | Comfortable. The export's role narrows to vendor-independence — surviving loss of the Neon account itself — rather than day-to-day recovery. |

Also record, in the same place: whether history retention is configured **per branch** and whether
the production branch actually has the project-level value applied. A project-wide setting that a
branch overrides is a trap.

### Restore procedure — branch from a timestamp

> **Offline boarding recovery: stop before cutover.** A restored database can rewind
> staff access, erasure history, meeting context and the receipt IDs used to retry
> offline roll call. The current procedure does not establish a non-rewinding
> recovery authority or prove that older servers and in-flight writers are stopped.
> Production cutover and reopening remain blocked until a supported external fence,
> exclusion and draining of all old writers, and reconciliation of post-snapshot
> evidence, revocations and erasures have been verified. A redeploy or new database
> URL does not establish these guarantees. Preserve the original branch when it is
> available and preserve device evidence; an unreadable device copy is not proof
> that it contains no unsent evidence. Use the shop's manual roll-call process while
> this safety condition is unresolved. This stop also applies to full-dump recovery
> and partial restores affecting authorization, erasure or safety evidence; isolated
> scratch-only drills that do not promote data or admit production writers may continue.

During ordinary reconnect, a witnessed seat or crew observation syncs automatically only while its meeting, assignment and causal context still match. An ambiguous observation remains on the device for review; it is not proof the server accepted it. Staff can review the current roster and explicitly record a new live mark, or use manual roll call. Checklist observations retain their existing status-aware sync; a vessel change is not currently checked for them, so staff must verify the current vessel's checklist. Independent observations can sync. The saved envelope and its pending grace still expire at the existing ceiling, after which only a loss notice remains.

A meeting or seat generation is a random fingerprint, not a counter (the `next_offline_generation` database function, `src/db/boarding/offline-generation.ts`), so a restore that rewinds a meeting will not re-issue the number a lost branch used (a collision has about a one-in-two-billion chance per edit): a device that saved a copy of the lost edit sends a witness that no longer matches, and its mark stays on the device for review; staff work that review, and until then the dock uses manual roll call. The restore drill (`src/features/boarding/offline-manifest-snapshots/restore-drill.postgres.test.ts`, real PostgreSQL) puts every table back to its backup-instant rows (a row copy, not a Neon branch restore) and shows this, a lost receipt retried to a single stored row, and the operator pause leaving the queue and database untouched. It proves what the application does; it does not prove the external fence, which stays the stop above. Draft, undeployed scripts for drilling that fence on isolated infrastructure are in [scripts/drill-4837](../../scripts/drill-4837/README.md). A device that saved its copy before the backup instant still matches a restored meeting that really is identical, which is correct.

Sync requires protocol 3; an older client receives a whole-request refusal before any event is written or settled. Current snapshot, upcoming and medical readers continue to use their existing protocol. Keep the same stable `AUTH_SECRET` across serving revisions: changing it invalidates outstanding witnesses, which must remain for review. Roll back only to code that enforces the same witness and generation checks; an older writer can accept an unverified mark or change a meeting without invalidating it. The restore stop above remains in force: automatic replay after restore is unsupported.

An operator may set `DIVEDAY_OFFLINE_SYNC_PAUSED=1` on a brake-equipped serving revision to refuse new offline sync requests in full, leaving their device queues pending. A Vercel environment change requires a redeploy and verified traffic routing; other revisions, jobs, live or review write routes, and requests already in flight are not stopped by this brake. It does not fence the database, protect readiness, reconcile lost receipts or establish a safe restore. Keep the cutover stop above in force, preserve the devices and use manual roll call. Current clients show the pause when they attempt sync; an empty live queue does not attempt sync, and an older cached shell can show only a generic connection error. The operator must tell staff to use manual roll call. The existing pending-copy expiry and loss notice remain in effect, so do not treat the brake as indefinite storage. Remove the pause only after the independently required fencing, drain and reconciliation have been verified.

Neon restores by **branching**, not by rewinding in place. The live database remains untouched
until it is repointed; creating a branch does not make a production cutover safe.

1. **Pick the target instant.** The last moment you believe the data was good — from the Sentry
   event, the deploy time, or the `cron_reminders.scan_complete` log line. Err earlier; you can
   branch again at a later instant, but you cannot un-write over good data.
2. **Create the branch.** Neon console → **Branches → New branch** → parent = the production
   branch, **Include data up to** = that timestamp. Name it for the incident
   (`restore-20260802-orders`), never `main-copy`.
3. **Verify before you cut over.** Connect to the branch's own connection string and check the rows
   the incident is about — count the table that lost rows, read back a specific `waiver_records`
   row's `integrity_hash`, confirm `SELECT max(created_at)` sits before the bad event. A branch that
   was cut a minute too late looks identical from the outside.
4. **Cut over only after the stop above is resolved** by updating `DATABASE_URL` and `DATABASE_URL_UNPOOLED` in the Vercel project
   (Production scope) to the restored branch's pooled/direct strings, then redeploy. `src/db/client.ts`
   picks the connection up at boot; there is no in-app switch.
5. **Complete any remaining reconciliation.** Everything written between the branch point and
   the cutover may be on the old branch only — bookings taken, waivers signed, Stripe webhooks
   received. The safety, revocation and erasure reconciliation named in the stop above must be
   verified before reopening. Stripe is authoritative for money and can be replayed; waivers
   cannot. Read the old branch when available and re-enter by hand what matters.
6. **Keep the old branch** until the incident is closed and written up. It is the only record of the
   window you just discarded.

Partial restore — pulling three rows back without moving the whole database — is the same first
three steps, then `INSERT ... SELECT` across a connection to the restore branch. The stop above
also applies when the rows affect authorization, erasure or safety evidence; a partial restore can
still reintroduce stale state and may require reconciliation.

## 2. Scheduled logical export

The second copy, in storage DiveDay controls under credentials Neon does not hold. It reuses the
export seam that already powers the staff CSV download, so it is code that is exercised and tested
rather than a backup-only path that rots.

**Be honest about its shape — these are the facts that decide how you use it:**

| Property | Reality |
| --- | --- |
| Scope | **Per shop, not full-database.** Every query in `src/db/export/shop-context.ts`, `src/db/export/diver-context.ts` and their read list `src/db/export/tables.ts` is `where(eq(<table>.shopId, shopId))`. A platform backup is a loop over shops, one bundle each; there is no single "dump everything" call. |
| Consistency | Each bundle is produced in one `read only` / `repeatable read` transaction (`src/db/export/index.ts`, the transaction options at the end of `loadShopExportBundleInput`), so a booking that commits mid-export can never appear in `bookings.csv` while its person is missing from `people.csv`. Bundles for *different* shops are separate transactions and are not consistent with each other. |
| Coverage | 34 CSVs, including `waiver_records.csv` (26 columns — carrying `integrity_hash`, `integrity_version`, and `medical_answers`) and `waiver_templates.csv` (**including the full `body`**, so a restored waiver can be reconstructed against the text that was actually signed rather than against whatever the current template says). |
| Photos | Every DiveDay-stored image or document URL referenced by any CSV is fetched and bundled byte-identically under `photos/<url pathname>` — including `import_source_document_url` and `import_source_medical_document_url` on waiver records. |
| Format | A zip, built in memory by `zipExportBundle` (fflate). Large shops produce large bundles; this is a memory-bound operation, not a stream. |

### The two gaps, stated plainly

**Credentials are deliberately excluded.** `NOT_INCLUDED` in `src/lib/records/export.ts` says it outright:
login accounts, password hashes, email-verification/password-reset/invite tokens, and staff
calendar-subscription links are never exported. That is *correct* for a portability export — a shop
walking away should not receive password hashes — and it is a **genuine hole for disaster
recovery**. Restoring a platform from bundles alone gives you every shop record and nobody who can
sign in. Recovery from bundles therefore includes re-inviting staff and forcing a password reset for
every account; plan for it rather than discovering it.

**Managed-media completeness is explicit.** Every export contains `media-manifest.json`, with
expected and included counts, each managed path, included byte count and SHA-256 checksum, or a
coded failure. It never contains signed URLs or provider exception text. Interactive exports still
return their CSVs and available media when one object fails. The README and manifest do not claim
that a missing object was copied.

Both scheduled backup destinations store the usable partial ZIP but report `media_incomplete`
rather than success. The weekly claim is not completed, the destination is not verified by that
attempt, and the existing failure alert/census and retry paths remain active. Inspect the manifest
in that attempted copy and repair access or retrieve the original; a green provider PUT alone is
not proof of a complete backup. Imported waiver/receipt documents are read through signed S3
requests restricted to their private namespaces, never by opening them publicly at CloudFront.

### Destination and credentials

| Thing | Value |
| --- | --- |
| Bucket | `DatabaseBackupBucket` (`infra/lib/infra-stack.ts` §11), default name `diveday-backups`, override with `--context backupBucketName=...`. **Bundles only.** The full-cluster dump moved to its own bucket on 2026-08-15 (§2c) |
| Properties | Versioned, `BlockPublicAccess.BLOCK_ALL`, SSE-S3, `enforceSSL`, `RemovalPolicy.RETAIN` |
| Lifecycle | Current versions never expire (H-20260730-evidence-retention-period-deletion retention is a legal call, not a lifecycle rule); Infrequent Access at 30 days, Glacier **Instant** Retrieval at 90; non-current versions expire at 90 days; incomplete multipart uploads abort at 7 days. **One rule, about bundles.** Nothing expires the `dumps/` prefix this bucket held until 2026-08-15 — those objects are abandoned, not drained, and a human deletes them by hand (§2c) |
| Uploader | IAM user `diveday-backup-uploader`, `s3:PutObject` + `s3:AbortMultipartUpload` only — no read, no delete, no list — and scoped to `exports/*`. It has no grant at all on the bucket live dumps go to, and the `exports/*` scoping is least privilege on its own terms, not a leftover of the split |
| Key convention | `exports/<YYYY-MM-DD>/<shop-slug>.zip` — date first so a whole run is one prefix |

The uploader's access key is minted by `cdk deploy` and delivered in the credentials secret
([§10 of the infrastructure runbook](infrastructure-runbook.md#10-the-credentials-secret)) as the
four `PLATFORM_BACKUP_*` values, which `pnpm infra:deploy` writes into `.env.vercel` like any other
application credential. It rode in the "Not .env values" section until 2026-08-12, while the runner
was undecided.

Shipping it to a third-party environment is acceptable *because* of how narrow it is: `s3:PutObject`
and `s3:AbortMultipartUpload` on this bucket's `exports/` objects, nothing else. It cannot list the
bucket, read an object back, or delete one — so a leak of the Vercel environment cannot become a
download of every shop's exported waivers. That is also why the freshness check below has to run
somewhere else.

The prefix half of that scoping was missing until 2026-08-15: the grant said `arnForObjects("*")`,
which is the *whole* bucket, and the bucket also held `dumps/`. So a leaked Vercel environment could
overwrite the weekly `pg_dump` — the one artifact that restores a login, since the bundles exclude
`user_accounts` and the bearer links in `capabilities` by design. It could never *read* one, which is
the property the whole design rests on and which was never at risk. Versioning meant the real dump
survived as a non-current version, so this was a risk rather than an incident, but nothing would have
said so: the freshness check only asked whether a dated prefix under `dumps/` was recent. It now also
checks that what is there is big enough to be a dump (§2c), which catches an accidental truncation as
well as a deliberate overwrite.

Three things came out of that finding and it is worth knowing which is which, because only the last
one is a guardrail. The grant was narrowed to `exports/*` (a fix). The freshness check gained a size
floor (a detector). And the dump moved to a **bucket of its own** the same day, so that no principal
holding Vercel-resident credentials has any grant on it at all — which is what makes the finding
structurally impossible rather than merely corrected, and is why this bucket's remaining scoping is a
habit rather than the thing holding the design up. The reasoning is the 2026-08-15 amendment in
[ADR 20260812-platform-database-dump](../architecture/decisions/20260812-platform-database-dump.md),
and it is written for whoever next adds something that can write here.

```bash
AWS_PROFILE=diveday-admin aws secretsmanager get-secret-value \
  --secret-id diveday/env --query SecretString --output text
```

### The runner (running since 2026-08-12)

`GET /api/cron/platform-backup`, **Mondays 05:00 UTC** (`vercel.json`), decided in
[ADR 20260812-platform-backup-runner](../architecture/decisions/20260812-platform-backup-runner.md).
For every non-demo shop it builds the bundle above and PUTs it to `exports/<YYYY-MM-DD>/<slug>.zip`.
Implementation is `src/features/records/backup-export/platform-backup.ts`; the bundle itself is assembled by
that module's `bundle.ts`, shared byte for byte with the shop-owned pass in §2b. Per-shop progress
keeps the bounded run fair ([ADR 20261027](../architecture/decisions/20261027-fair-platform-backup-scheduling.md)).

| Property | Reality |
| --- | --- |
| Cadence | Weekly, Mondays 05:00 UTC — an hour after the shop-owned pass, so the two never contend for the same function slot |
| Idempotency | The deterministic date key and versioned bucket make a repeated PUT additive. A database checkpoint records each shop's last attempt and last successful PUT; every invocation still tries all shops it can admit |
| Scope | Non-demo shops. The seeded `blue-mantis` fixture is flagged `isDemo`, so **a local or e2e run of this pass stores nothing** — that is correct, and it means the pass cannot be smoke-tested against the seed |
| Bound | A soft deadline at 240s of the 300s ceiling stops the pass *starting* new shops; one already in flight finishes. A stopped pass reports `skipped` in its log line, response, and census, and answers 500. The next invocation orders least-recently-attempted shops first, so untouched shops are admitted ahead of shops already attempted |
| Failure handling | Per shop, coded, never thrown: one shop's failure never costs another its backup. A pass with any failure answers 500 and checks in to Sentry as `error` |
| Unconfigured | Without the four `PLATFORM_BACKUP_*` values the route answers **501** and stores nothing — and deliberately does *not* check in to Sentry, so a deployment that was never given the credential cannot read as a healthy weekly backup forever |
| Monitors | Sentry cron monitor `diveday-platform-backup`; the `cron_platform_backup.pass_failed` log code feeds the existing `CronPassFailures` CloudWatch alarm |

**What this does not tell you is whether a bundle is actually there.** The uploader is write-only, so
the route knows only that each PUT was accepted. That question is answered by the watchdog below.

### The watchdog: is the backup actually landing?

`diveday-backup-freshness-check`, a Lambda on an EventBridge Scheduler rule (**Tuesdays 06:00 UTC**,
`infra/lib/infra-stack.ts` §19). It emails the observability topic when the newest run is:

| Reading | `status` | What it means |
| --- | --- | --- |
| No `exports/<date>/` prefix at all | `never_run` | The pass has never succeeded, or is writing somewhere else |
| Newest prefix over 8 days old | `stale` | At least one weekly run was missed |
| Prefix exists, no `.zip` under it | `empty` | The pass started and stored nothing |
| No `_run.shops-…` census object | `census_missing` | The pass died mid-run, so an unknown number of shops were never reached. Treat the bundle count as a floor, not a total |
| Census reports `skipped > 0`, or fewer `.zip`s than it claims it stored | `incomplete` | **Shops are silently losing their backup** — see below |

The last two arrived on 2026-08-14. Before them the check could see that *a* run landed but not how
big it should have been, which hid the failure that gets worse as the product succeeds. The pass
stops starting new shops once 240 seconds of its 300-second slot are gone. Its durable attempt order
now rotates admission across invocations, while the watchdog still reports any invocation that
does not cover the full estate.

`incomplete` is therefore not a "busy week" to ride out. It alarms on **any** skip. The durable
per-shop checkpoint rotates admission order across invocations and weeks, but does not claim that
all shops finish within one weekly period. Each census remains the truthful outcome of its own
invocation, so a partial pass stays visible to the watchdog.

When the dump is sound, the same check logs its day as the CloudWatch metric `DiveDay/Backups
NewestDumpDay`, which is the date `/platform` shows (ADR 20261223-platform-health-page).

### How the census reaches the watchdog

The pass files one object per run whose **key** carries the numbers:

```
exports/2026-08-14/_run.shops-40.stored-25.failed-0.skipped-15
```

The counts are in the key rather than in a JSON body on purpose. The watchdog holds `s3:ListBucket`
and **nothing else** — no `GetObject`, asserted by its own test in `infra/lib/backup-freshness.test.ts`
— because the reason the uploader credential is safe to keep in Vercel is that no principal
reachable from the app can read a bundle back, and a weekly unattended Lambda with `GetObject` on
those bundles is exactly the principal an attacker would want. A listing returns keys, so a key that
carries the census is read for free, with no new IAM and no second call.

The object *does* have a JSON body (`{shops, stored, failed, skipped, completedAt}`) for an operator
who is already in the console and can open it. Nothing automated reads it — the key is the contract,
the body is the courtesy. The format lives in `platformBackupCensusKey`
(`src/features/records/backup-export/period.ts`) and is pinned to the Lambda's regex by a test that recovers
that regex from the synthesized template, so the two cannot drift apart silently.

A refused census never fails the pass: every bundle is already stored by then, and answering 500
would report a good backup as broken. It is a `cron_platform_backup.census_failed` log line, and a
`census_missing` alarm from AWS a day later.

It lives in AWS rather than in the app for two reasons that are each sufficient on their own: the
application literally cannot see the bucket (the uploader has no `ListBucket`, which is what stops a
leaked deployment credential reading a shop's exported waivers back out), and an alarm that runs on
Vercel cannot fire when the failure *is* Vercel — a suspended project takes the cron, its log line,
and its Sentry check-in with it, and silence looks identical to a quiet healthy week.

Test it by hand without waiting for Tuesday:

```bash
AWS_PROFILE=diveday-admin aws lambda invoke \
  --function-name diveday-backup-freshness-check /dev/stdout
```

It answers `{"status":"ok"|"stale"|"empty"|"never_run"|"census_missing"|"incomplete", ...}` and
only emails on the last five.

> **Aaron, first run with an agent** (§4's first-run checklist, step 2) — **Record where production
> secrets are backed up.** `AUTH_SECRET`, `CRON_SECRET`, `SECRET_ENCRYPTION_KEY` and the Stripe/AWS
> SES/Twilio keys exist only in Vercel's project settings. Losing the Vercel account loses them, and
> `AUTH_SECRET` in particular is not regenerable without invalidating every outstanding session and
> every `recap-links.ts`-signed token; losing `SECRET_ENCRYPTION_KEY` locks out every two-factor
> staffer and every sealed shop credential. The first three are derived from `APP_SECRET_SEED`
> (`scripts/distribute-env.mjs`), so that one value is what has to be in the vault, beside the
> Stripe pair the [infrastructure runbook](infrastructure-runbook.md) already says lives in
> 1Password. Name the password manager or vault holding them, and the date last verified.

## 2b. Shop-owned weekly backup (running since 2026-08-04)

The complementary layer a shop controls end to end
([ADR 20260804-shop-owned-backup-export](../architecture/decisions/20260804-shop-owned-backup-export.md)):
`/api/cron/backup-export` (Mondays 04:00 UTC, `vercel.json`) builds the same per-shop export
bundle §2 describes — every CSV, the README, bundled photos — adds the shop-wide `trips.ics`
calendar document, and PUTs it to the S3-compatible bucket the shop configured at
`/shop/<slug>/settings/backups` (its own Settings page — ADR
20260806-one-data-out-surface). Implementation lives in `src/features/records/backup-export/`.

Operationally distinct from §2 in every way that matters during an incident:

| Property | Reality |
| --- | --- |
| Who holds it | The shop. Endpoint, bucket, and credentials are the shop's own (AWS S3, Cloudflare R2, Backblaze B2, MinIO — anything SigV4). DiveDay stores the secret key AES-sealed (`src/lib/platform/secret-box.ts`, same posture as WhatsApp tokens) and never returns it, even to the shop. |
| Coverage | Only shops that configured a destination. This is a product feature, not a platform guarantee — never count it as "DiveDay has offsite backups". |
| Cadence / idempotency | Weekly, at most one succeeded scheduled delivery per shop per ISO week. Scheduled objects include the attempt number (`<prefix>/diveday-backup-<slug>-<ISO week>-attempt-<n>.zip`), and manual objects include the delivery id (`<prefix>/diveday-backup-<slug>-<ISO week>-manual-<delivery-id>.zip`), so overlapping or expired uploads cannot replace a newer attempt. |
| Failure handling | Every attempt is a row in `shop_backup_deliveries` with a coded outcome, shown in the shop's own delivery history. A live claim skips another scheduled run; an expired claim can be retried, and a late attempt is marked Replaced with its object key if its upload already landed. Manual runs remain independent and each has a unique object key. A failed week is retried on the next weekly tick — never inside the same pass. A Sentry cron monitor (`diveday-backup-export`) plus a per-failure Sentry event cover the DiveDay side. |
| Gaps | Exactly §2's: credentials/`user_accounts` never exported, and a photo that fails to fetch is silently absent. A shop restoring from its own bundle re-invites staff the same way §2's procedures do. |
| Restore | The bundle is the standard export zip — the quarterly test's step 4 and the import path in step 5 apply verbatim to a shop-owned copy. |

`SECRET_ENCRYPTION_KEY` matters here: a stored destination credential opens under
`SECRET_ENCRYPTION_KEY_PREVIOUS` after a rotation, and is re-sealed when the shop next saves its
destination. Removing the previous key before then surfaces as `credential_unreadable` delivery
failures until each shop re-enters its key. The procedure is in the
[infrastructure runbook](infrastructure-runbook.md#rotating-the-secret-sealing-key).

## 2c. Full-cluster `pg_dump` (running since 2026-08-12)

The layer that can restore a **login**, decided in
[ADR 20260812-platform-database-dump](../architecture/decisions/20260812-platform-database-dump.md).
Everything §2 and §2b describe is built from the export seam, which withholds credentials by design —
so before this existed, a restore from bundles alone produced every shop, every booking, every waiver,
and nobody who could sign in. This closes that, and the per-shop export goes back to being purely the
portability feature it was built as.

| Property | Reality |
| --- | --- |
| What it is | `pg_dump --format=custom --no-owner --no-privileges` over the whole cluster, gzipped. Covers `user_accounts` and `capabilities` (account tokens, calendar feeds) — and everything else — in one file |
| Host | CodeBuild project `diveday-database-dump` (`infra/lib/infra-stack.ts` §20), using the digest-pinned Postgres 17 image in `config/postgres-image/Dockerfile`. `pg_dump` may be newer than its server, never older, so revisit the major version when Neon upgrades |
| Cadence | Weekly, **Mondays 05:30 UTC**, EventBridge Scheduler → `codebuild:StartBuild`. Half an hour after the export pass, a day before the watchdog, so one week's dump and one week's bundles share a run date |
| Key convention | `dumps/<YYYY-MM-DD>/diveday.dump.gz` in `DatabaseDumpBucket`, default name `diveday-database-dumps`, override with `--context dumpBucketName=...`. **Not** the bundles' bucket, since 2026-08-15 — and there is no second place to look, see the abandoned prefix below |
| Retention | **35 days, then deleted** — a lifecycle rule over the whole bucket, deliberately the opposite of the bundles' "never expire". The file holds every password hash and every medical answer in the platform, and it answers a question asked within days of a loss, never months. `DUMP_RETENTION_DAYS` in `infra/lib/infra-stack.ts` is the one number to change if H-20260730-evidence-retention-period-deletion lands somewhere else |
| Versioning | **Off, on purpose.** On a versioned bucket a lifecycle expiration writes a delete marker and keeps the bytes as a non-current version, so "35 days" would mean the file exists for up to 70. Unversioned, the number in the row above is the real one. The trade — no non-current copy to fall back on after a bad overwrite — costs nothing here: the only writer holds no `DeleteObject` and writes a date-stamped key, so the worst it can touch is *today's* dump |
| Credential | `diveday/database-url-unpooled` — the **direct** connection string, not the pooled one (a transaction-mode pooler is unreliable for `pg_dump`, same reason migrations use the direct connection). The manually dispatched **Backup setup** workflow retrieves it from Neon's Management API with an explicit branch, database and role and `pooled=false` and stores it here; a build refuses with a named message while the value is still `unset` |
| Who can read a dump | Nobody reachable from the app. The job's own role is `PutObject`/`AbortMultipartUpload`/`GetObject` scoped to `dumps/*` **in this bucket only** — it has no grant of any kind on the bundles' bucket, and it cannot delete. The uploader credential that lives in Vercel has no grant here. Reading a dump back needs the admin profile |
| Streaming | `pg_dump \| gzip \| aws s3 cp -` under `set -o pipefail`. No temp file. **`pipefail` is load-bearing**: without it the build's status is the upload's, so a `pg_dump` that died mid-stream would store a truncated dump and report success |
| Monitors | The same weekly `diveday-backup-freshness-check`, still **one** function after the bucket split — it lists this bucket too (one extra `s3:ListBucket`, no second watchdog) and alarms when the newest dump is missing or over 8 days old, before it checks the bundles, so a week where both broke raises both alarms. Since 2026-08-15 it also alarms when the newest dump is **under 4 KiB**, which is far below any real dump (DiveDay's schema alone gzips to more than that with no rows in it): a date proves a run started, not that it left a restorable file. That catches a `pg_dump` truncated despite `pipefail`, an empty object, and an overwrite. One alarm per broken week — a dump stale enough to alarm on its age does not also alarm on its size |

The infra deploy workflow provisions the direct URI after `cdk deploy`. GitHub environment values do
not cross boundaries, so the existing Neon credentials on `restore-drill` also need to be available
on the already reviewer-gated `infra-deploy` environment: `NEON_API_KEY` as an environment secret
and `NEON_PROJECT_ID` as an environment variable. The workflow checks both before it starts any
deployment. GitHub cannot reveal an already-saved secret; use its original source, or create a
replacement key and update both environments. The URI itself is never a GitHub secret or a
CloudFormation value. The workflow compares the returned URI with Secrets Manager and writes only
when it changed; when a fresh stack still has `unset`, it also starts one initial dump build.

To run another dump by hand:

```bash
AWS_PROFILE=diveday-admin aws codebuild start-build --project-name diveday-database-dump
AWS_PROFILE=diveday-admin aws s3 ls s3://diveday-database-dumps/dumps/ --recursive
```

### Deploying the split, and the abandoned `dumps/` prefix it leaves behind

The dump shared `diveday-backups` with the export bundles until 2026-08-15, when it moved to
`diveday-database-dumps` so that nothing holding Vercel-resident credentials has a grant on it (the
reasoning is the ADR amendment; this is the operational half). After a first deployment, the
**Backup setup** workflow provisions the URI and starts one dump if the secret was still `unset`;
after that there is exactly one bucket a restore looks in. Infrastructure deployment never calls
Neon or starts a dump.

1. **Deploy.** `pnpm infra:deploy` creates `diveday-database-dumps`, repoints the CodeBuild project's
   `BUCKET` at it, and gives the freshness check its second `ListBucket`. One CloudFormation update;
   nothing is copied and nothing is deleted.
2. **Run backup setup, then confirm the first dump landed.** In GitHub Actions, select
   **Backup setup** (`backup-setup.yml`) on `main`. Enter the production Neon branch ID,
   database name and database owner role from Neon's connection dialog. The API requires a
   database and role; supplying only `pooled=false` caused HTTP 400. Approve the existing
   `infra-deploy` environment gate. Its `NEON_API_KEY`, `NEON_PROJECT_ID` and
   `AWS_CDK_DEPLOY_ROLE_ARN` settings are reused; no new environment is needed. The URI stays
   out of GitHub settings and logs. Run setup again after a database password, role or target
   change. It refreshes a changed secret and starts one CodeBuild run only on the first seed.
   A green setup means the build was submitted; check CodeBuild completion and the bucket:

   ```bash
   AWS_PROFILE=diveday-admin aws codebuild start-build --project-name diveday-database-dump
   AWS_PROFILE=diveday-admin aws s3 ls s3://diveday-database-dumps/dumps/ --recursive
   ```

   If there is no build after the first deployment, check the Backup setup workflow's
   `Provision the direct Neon dump connection` and `Start the first database dump` steps before
   invoking CodeBuild manually.
3. **Confirm the watchdog agrees**, without waiting for Tuesday:

   ```bash
   AWS_PROFILE=diveday-admin aws lambda invoke \
     --function-name diveday-backup-freshness-check /dev/stdout
   ```

   `newestDump` should be today and `dumpBytes` a plausible size.

**The dumps written before the split are abandoned, not migrated.** They were never copied into the
new bucket — a copy re-dates an object and restarts its expiry clock — and for one day the stack kept
a `drain-legacy-database-dumps` lifecycle rule over `s3://diveday-backups/dumps/` so they would age
out on their own, roughly 70 days out because that bucket is versioned and an expiry there writes a
delete marker rather than deleting bytes. **That rule is gone**, and so is the wait: DiveDay is
pre-pilot with no users and a deliberately disposable database
([H-20260814-production-database-disposable](../product/human-decisions/README.md)), so what is under that prefix is dumps of seeded demo data —
no diver's medical answer, no real shop's waivers, and no password hash anybody uses. Keeping a
lifecycle rule, a test and a ten-week reminder alive to tidy data nobody would miss costs more than
the data is worth. This paragraph is the record for whoever opens that bucket later and wonders what
those objects are.

What that means in practice, stated plainly because it is the one consequence:

- **A restore looks in `diveday-database-dumps` and nowhere else.** There is no second place, and no
  pre-2026-08-15 dump is part of any recovery plan.
- **Nothing expires those objects any more.** They sit in a versioned, `BLOCK_ALL`, SSE-S3 bucket
  until a human removes them. Nothing reachable from the application can read them — the uploader
  credential in Vercel is write-only into `exports/` — but they are storage nobody is watching.
- **Removing them is a human's job, run once, by hand.** Not automated anywhere in this repo, and
  nothing schedules it. Note that `aws s3 rm --recursive` on a versioned bucket only writes delete
  markers and leaves every byte behind as a non-current version, so it is the wrong command here:

  ```bash
  # 1. Look first. This is the honest count -- `aws s3 ls` stops showing an
  #    object once a delete marker is over it, while the bytes are still billed.
  AWS_PROFILE=diveday-admin aws s3api list-object-versions \
    --bucket diveday-backups --prefix dumps/ --query 'length(Versions || `[]`)'

  # 2. Collect every version AND every delete marker under the prefix. Re-read
  #    the prefix in this command before running it: pointed at exports/ it
  #    would delete every shop's export bundle, which nothing else protects.
  AWS_PROFILE=diveday-admin aws s3api list-object-versions \
    --bucket diveday-backups --prefix dumps/ \
    --query '{Objects: [Versions, DeleteMarkers][].{Key: Key, VersionId: VersionId}}' \
    --output json > legacy-dumps.json

  # 3. Delete them. `delete-objects` takes at most 1000 keys per call, so repeat
  #    steps 2 and 3 until step 1 answers 0.
  AWS_PROFILE=diveday-admin aws s3api delete-objects \
    --bucket diveday-backups --delete file://legacy-dumps.json
  ```

### Restore procedure — accounts and everything else

Before promoting a full-dump restore or admitting production writers, resolve the
[offline boarding recovery stop](#restore-procedure--branch-from-a-timestamp) above.

A full recovery is two parts, in this order, and the order matters: the dump is the base and the
bundles are what happened after it.

1. **Branch or provision a target.** A fresh Neon branch (or project, if the account itself is what was
   lost), and its direct connection string.
2. **Fetch the newest dump and check its size** before trusting it — a few hundred bytes means a failed
   run stored something, which the `pipefail` guard should make impossible but is worth a glance.

   ```bash
   AWS_PROFILE=diveday-admin aws s3 cp \
     s3://diveday-database-dumps/dumps/<YYYY-MM-DD>/diveday.dump.gz . && ls -l diveday.dump.gz
   ```

   This is the only bucket to look in. Objects still sitting in `s3://diveday-backups/dumps/` are
   pre-2026-08-15 dumps of seeded demo data, abandoned deliberately and part of no recovery plan —
   see the section above.
3. **Restore it.** `--no-owner --no-privileges` again on the way in, because the target's roles are not
   the source cluster's:

   ```bash
   gunzip -c diveday.dump.gz | pg_restore --dbname="<target direct URL>" \
     --no-owner --no-privileges --exit-on-error
   ```
4. **Sign in.** This is the step that was impossible before this layer existed: staff accounts,
   password hashes and tokens are present, so nobody has to be re-invited and no password reset has to
   be forced.
5. **Replay anything newer than the dump** from the export bundles (§2, and the import path in §4's
   step 5). The dump is at most a week old; the bundles are the same age, so in practice this step
   covers the gap between the two run times rather than a week of work.

Photos are still the gap §3 describes: the dump carries the blob *URLs*, not the bytes. The bundles'
`photos/` directories are the only copy.

## 3. Media object storage posture

The `diveday-media` S3 bucket is where every uploaded image and imported waiver document lives,
written through the seam in `src/lib/platform/storage/` and recognised by `isManagedStorageUrl`
(`src/lib/platform/blob-host.ts`), which matches the configured bucket's own origins and nothing
else. It replaced Vercel Blob on 2026-08-26 (AWS-8).

The stack enables versioning and expires noncurrent versions after 30 days. Current objects do
not expire. This is recovery from overwrite or ordinary deletion, not an independent backup or a
change to evidence retention. The policy takes effect only after an approved deployment and cannot
recover objects permanently deleted before versioning was enabled.

Ordinary deletion creates a delete marker. Diver-owned retired files retain subject attribution in
the deletion ledger, so later erasure also finds files already detached from current records.
Authorized erasure first hides the exact key behind a marker, lists every version, deletes its bytes
first and its markers last, then verifies absence. Failures remain
in the media-deletion ledger and the erasure notice says work remains. Retries preserve the permanent
erasure mode. A missing storage configuration is a failure, not proof of deletion.

Recovery is an operator procedure, not a public app permission: identify the shop's authorized object
from its record or deletion ledger; check that no erasure or incident restriction applies; inspect S3
versions; and restore the approved version as a new current version. Do not remove a delete marker
blindly, which can expose an older confidential file. Restoring a database snapshot must never replay
an erased object's bytes. The app uploader has no GetObjectVersion grant; version reads and recovery
require separately authorized operator access. This change grants no live deployment or restoration.

The recovery window increases storage cost and retains ordinary deleted content for up to 30 days
plus S3 lifecycle processing time. Provider version deletion does not recall already downloaded
copies or independently stored export bundles. Existing CDN caches follow their own expiry; sensitive
source documents remain blocked at the public edge. Keep exports under the existing erasure process.

## 4. Restore tests

Restore evidence has three parts: the first full-dump restore (now logged below), the monthly drill
(automated), and the quarterly test (by hand, for the parts a drill cannot do). The successful
2026-10-29 run verifies the dump restore and selected record and manifest reads; it does not complete
the password-sign-in or export-bundle checks. Every run goes in the log at the end of this section.

### First restore: Aaron, with an agent holding this runbook

Aaron's call ([H-20261023-first-restore-run-by](../product/human-decisions/README.md)) was for him to run the first restore
with an agent holding this runbook, followed by the monthly drill. The first successful full-dump
restore is recorded below: run 40818998626 on 2026-10-29 restored the dump to a scratch branch,
checked account/person/shop/role records, read a future manifest, and deleted the branch. It did not
test a real password sign-in or a per-shop export bundle. The Neon restore window and production
secrets-backup location are still unrecorded. The agent never pastes a connection string, a password
or a row into the chat or the log.

1. **Record the Neon restore window.** Neon console → the DiveDay project → **Settings → Storage**
   (*History retention* / *Restore window*). The agent writes the days, the plan name and today's
   date into §1's note, replacing its "Aaron, first run with an agent" line, and fills the *Neon
   window* column of the log row.
2. **Record where the secrets are backed up.** Aaron opens the password manager and confirms it
   holds `APP_SECRET_SEED` (from which `AUTH_SECRET`, `CRON_SECRET` and `SECRET_ENCRYPTION_KEY` are
   derived), the Stripe pair, and the AWS admin profile's recovery. The agent writes the vault's
   name and today's date into §2's secrets note, replacing its "Aaron, first run with an agent" line.
   No secret value is read aloud or written down.
3. **Confirm production carries `SECRET_ENCRYPTION_KEY`.** Since 2026-10-23 a production deploy
   without it fails at build (`pnpm check:repo env`, [deploy runbook](deploy-and-migrations-runbook.md)).
   `pnpm dlx vercel@69.12.0 env ls --environment production` lists it by name; if it is missing, `pnpm infra:deploy`
   distributes it before the next merge to `main`.
4. **The first full-dump restore is complete.** Run 40818998626 restored the newest dump on a
   scratch branch and deleted that branch. To repeat it by hand, use Aaron's machine with Docker
   running, the admin profile signed in, and a Neon API key in the shell (Neon console → **Account
   settings → API keys**; delete it after the session if the drill's own key is not made yet):

   ```bash
   AWS_PROFILE=diveday-admin NEON_PROJECT_ID=<project id> NEON_API_KEY=<key> node scripts/restore-drill.mjs
   ```

   It is the same script the monthly workflow runs: newest dump, scratch branch, empty database,
   `pg_restore`, the seeded owner's sign-in, tomorrow's manifest, branch deleted. It prints a log row
   at the end when `GITHUB_STEP_SUMMARY` names a file; otherwise the agent writes the row from the
   printed timings. If it reports a branch it did **not** delete, delete that `restore-drill-*`
   branch in the Neon console now.
5. **Do what the drill cannot.** On a branch restored by §2c's procedure (the drill deletes its
   own): sign in to a local `pnpm dev` pointed at the restore with a real staff password
   (the drill's seeded owner signs in through the demo bypass, never a bcrypt compare), and open one
   signed waiver to check its `integrity_hash` still verifies. Then delete the branch.
6. **Set the drill up to run alone.** In GitHub → Settings → Environments, create `restore-drill`.
   Under **Deployment branches and tags**, choose **Selected branches and tags** and add `main` only;
   tick **Required reviewers** and add Aaron. Without the branch rule, any pushed branch can name
   the environment and get its Neon key and its AWS role, and agents push branches all day. Then
   give it what the next section lists. Run the workflow once from its **Run workflow** button on
   `main`, approve it, and watch it go green.
7. **Keep the log current** below. H-20261023-first-restore-run-by remains open until the owner records the Neon restore
   window and secrets-backup location, and the remaining first-run checks are complete.

### Monthly restore drill (`.github/workflows/restore-drill.yml`)

On the 2nd of each month at 07:00 UTC, and on demand from the workflow's **Run workflow** button,
`scripts/restore-drill.mjs`:

1. lists `s3://diveday-database-dumps/dumps/`, takes the newest `diveday.dump.gz`, and refuses one
   under 4 KiB (the watchdog's floor, §2c);
2. creates a Neon branch named `restore-drill-<UTC minute>-<run id>` and a new, empty database
   `restore_drill` on it;
3. restores the dump into that database with `pg_restore --no-owner --no-privileges
   --exit-on-error`, in the dump job's own Postgres major (`postgres:17-alpine`, pinned by digest
   in `POSTGRES_IMAGE`), printing only fixed failure categories and counts, because a Postgres
   error, `DETAIL` or `CONTEXT` line can quote row values;
4. applies committed migrations with `scripts/restore-drill-migrate.ts` to align the weekly dump with the current application's schema. It rechecks the scratch branch, requires the actual database to be `restore_drill` and the restored core tables and nonempty migration ledger to exist, and never seeds demo records. A migration failure stops verification and still deletes the branch; this proves recovery plus schema upgrade, not that the historical dump already has today's schema;
5. runs `scripts/restore-drill-verify.ts` against it: the seeded owner signs in through
   `verifyCredentials`, the function sign-in calls; production holds no seeded owner, so when that
   sign-in is refused it reads the restored records instead (an active account, its live person, the
   shop and a staff role, with no password check) and says so in the log. Then every departure
   tomorrow in a chosen shop's zone loads its manifest through `getTripManifest` (the next
   departure after now when tomorrow has none; no shop with a departure at all is a failure). It
   opens its own connection rather than `getDb()`, because `getDb()` seeds the demo shop and would
   repair a restore before checking it, and it pins that connection's `search_path` to `public`,
   because `pg_restore` leaves an empty one on the scratch branch;
6. deletes the branch, and writes the timings and a log row to the run's step summary.

The branch is created with a Neon expiry three hours out, and the workflow's `if: always()` step
(`node scripts/restore-drill.mjs --sweep`) deletes this run's branch and any `restore-drill-*`
branch over an hour old, through the same default-and-protected check. So a run killed by a
timeout or a **Cancel workflow**, or a branch create that timed out after Neon made it, does not
leave a copy of production behind. Every step has a timeout, the drill step's is above the
script's own worst case, and they add up to less than the job's (`scripts/restore-drill.test.mjs`).

**It never touches the production branch.** It restores into a database it created on a branch it
created, never into the copy of production that branch starts with, and it deletes only the branch
id it created after checking that branch is named `restore-drill-*` and is neither the default nor a
protected branch (`scratchBranchProblem`, tested in `scripts/restore-drill.test.mjs`). Neon refuses
to delete a default branch anyway; the check is the second lock. A red run on `main` opens a
`ci-red` issue (`scripts/workflow-alert.mjs`); a run that could not or would not delete its branch
is red and leaves the name in the log.

What it needs, all on the `restore-drill` GitHub environment. **The environment must admit
deployment branch `main` only, with a required reviewer** (first-run step 6). `workflow_dispatch`
runs the workflow file as the chosen ref has it, so on an environment without that rule a pushed
branch can rewrite the drill's guards, or add a workflow naming `restore-drill`, and read
everything below; a Neon branch also inherits production's role passwords. The job's `if` on the
default branch is a second lock only, since a branch can edit it. The required reviewer also
approves each monthly scheduled run before it starts. Subprocesses get a short env allowlist
(`SUBPROCESS_ENV_KEYS`), which stops the keys being inherited or printed, not a hostile dependency.

| Name | Kind | Where it comes from |
| --- | --- | --- |
| `NEON_API_KEY` | secret | Neon console → **Organization (or Account) settings → API keys**. A project-scoped key on the DiveDay project when the plan offers one; it creates and deletes branches and databases |
| `NEON_PROJECT_ID` | variable | Neon console → the DiveDay project → **Settings → General → Project ID** |
| `RESTORE_DRILL_ROLE_ARN` | variable | The `GitHubActionsRestoreDrillRoleArn` stack output (`GitHubActionsRestoreDrillRole`, `infra/lib/infra-stack.ts` §18): an IAM role trusting GitHub's OIDC provider for `repo:AaronBuxbaum/diveday:environment:restore-drill` only, allowed `s3:ListBucket` on `diveday-database-dumps` (prefix `dumps/`) and `s3:GetObject` on `dumps/*`, nothing else, and no secret read. Set it with the `restore-drill-role-variable` manual action: `gh variable set RESTORE_DRILL_ROLE_ARN --env restore-drill --repo AaronBuxbaum/diveday --body <arn>`. Until the stack is deployed and the variable set, the workflow stops at its first step naming it, and the drill runs by hand as in the first-run checklist |
| `DUMP_BUCKET` | variable, optional | Only when the stack was deployed with `--context dumpBucketName=...`; defaults to `diveday-database-dumps` |

The dump holds every password hash and medical answer in the platform. On the runner it lives for
the length of the job in a temporary directory the script removes, nothing uploads it as an
artifact, the connection string is masked in the log, and the scripts print counts and ids only.
The role can read every dump. Its trust policy names the `restore-drill` environment, and only the
environment's branch rule keeps that to `main`: by default an environment admits every branch.
The verify step gets a minimal environment (`subprocessEnv`): no Neon key, AWS session or GitHub
token, which lives on the two alert steps only.

The dump and restore drill share the digest-pinned Postgres image in
`config/postgres-image/Dockerfile`. Dependabot checks it weekly and opens a pull request for a new
digest; the infrastructure workflow shows the resulting CDK diff. Merging updates the restore drill,
but the running dump job keeps its old image until the CDK stack is deployed through the approved
`infra-deploy` workflow. Run that deployment after reviewing and merging an image update.

### Quarterly restore test

The by-hand test of everything the drill does not reach: the bundles, the import path, a real
password, a waiver's integrity hash. Run it once a quarter and record the result in the log below.
It should take under an hour.

1. **Pick a target** — a timestamp roughly 24 hours ago, one shop's most recent export bundle from
   `s3://diveday-backups/exports/`, and the most recent dump from `s3://diveday-database-dumps/dumps/`
   (two buckets since 2026-08-15, §2c).
2. **Branch the database.** Neon console → new branch from the production branch at that timestamp.
   Note how long the branch takes to become available; that number is your real RTO.
3. **Connect and verify.** Point a local `DATABASE_URL`/`DATABASE_URL_UNPOOLED` at the branch and
   run `pnpm dev`. Sign in as a staff user. Open a trip's manifest and a signed waiver. The waiver
   is the test that matters: it must render, and its `integrity_hash` must still verify.
4. **Restore from the bundle, independently.** Download the shop's zip from `s3://<backup
   bucket>/exports/<date>/<shop-slug>.zip`. Confirm: `waiver_records.csv` opens and has the expected
   row count; `waiver_templates.csv` contains a full `body`, not a truncated one; the file count
   under `photos/` matches the distinct managed-blob URLs in the CSVs (this is the silent-drop
   check — a mismatch is a failed test, not a curiosity).
5. **Exercise the import path** for at least one CSV through
   `src/app/shop/[shopSlug]/settings/import/` into a scratch shop, so the round trip is proven and
   not assumed.
6. **Restore the dump into an empty branch and sign in** (§2c's procedure). This is the step that
   proves the layer the bundles cannot cover: a `pg_restore` that completes without `--exit-on-error`
   firing, followed by a real sign-in with a real staff password. A dump that restores but whose
   accounts do not authenticate is a failed test, not a partial pass — record it as one.
7. **Tear down** — delete the Neon branch and the scratch shop. Leaving a restore branch alive costs
   storage and, worse, invites someone to connect to it later thinking it is production.
8. **Record the run below**, including anything that surprised you. "Everything fine" with no notes
   is the least useful possible entry.

### Restore test log

| Date run | Who / run | Neon window at the time | Branch-available time (RTO) | Bundle verified | Dump restored | Password sign-in | Findings |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-10-29 | GitHub Actions, [run 40818998626](https://github.com/AaronBuxbaum/diveday/actions/runs/40818998626) | Not recorded | Not recorded | No | Yes — latest full dump restored to a scratch branch | No | Account/person/shop/role records checked and a future manifest read; branch deleted. No real password sign-in or per-shop bundle verification. |

## What this runbook does not cover

- **No per-shop export bundle has been restored and verified.** The 2026-10-29 drill restored the
  full-cluster dump and checked selected records plus a future manifest; it did not verify a bundle,
  exercise the import path, or open a signed waiver. Those checks remain in the quarterly test above.
- **The export's credential gap is now covered elsewhere, not fixed in the export.** §2c's
  full-cluster dump carries `user_accounts` and `capabilities`; the bundles still
  do not and still should not. What that means practically: a restore from bundles *alone* still yields
  nobody who can sign in, so recovery is the two-part procedure in §2c rather than one artifact.
- **The photo gap is unchanged, by either layer.** A photo that fails to fetch is still dropped
  silently from a bundle (§2), and the dump carries blob *URLs*, not bytes — so the bundles' `photos/`
  directories remain the only copy of an image.
- **A real password sign-in has not been tested on a restored branch.** The successful workflow run
  checked restored account records and read a manifest, but did not authenticate with a staff
  password. Complete that check under §4 before treating sign-in recovery as verified.
- **No cross-region or cross-account copy.** Backups sit in the same AWS account as everything else
  in `infra/lib/infra-stack.ts`. Losing that account loses them. Versioning plus `RETAIN` plus a
  write-only uploader is the mitigation, and it is a partial one.
- **No restore-time objective is promised.** Nobody has measured one; step 2 of the quarterly test is
  what will produce the first real number.
- **Stripe, AWS SES, and Twilio hold their own records** and are not backed up here. Stripe is
  authoritative for money in a restore conflict, and that is deliberate.
- **Retention itself is undecided.** H-20260730-evidence-retention-period-deletion has a working default of "indefinite" and no legal answer.
  The lifecycle rule in §11 was written to never be the thing that deletes evidence; when H-20260730-evidence-retention-period-deletion lands,
  both the rule and this runbook need revisiting.

## When a restore goes wrong

| Symptom | Look at |
| --- | --- |
| The branch you need is older than Neon will go | The PITR window at the top of this file — if it is unrecorded, that is the finding. Fall back to the newest export bundle in S3 and accept its gaps (no credentials, possibly missing photos) |
| Restored app boots but nobody can sign in | Expected when restoring from export bundles alone: `user_accounts` and the account tokens in `capabilities` are never exported (`NOT_INCLUDED`, `src/lib/records/export.ts`). Restore the newest dump from `s3://diveday-database-dumps/dumps/` first (§2c) and layer the bundles on top; re-inviting staff and forcing password resets is now the fallback for when no dump is available, not the standard procedure |
| No dump in `diveday-database-dumps` at all | Either the `diveday/database-url-unpooled` secret was never filled in, so every build refused (§2c, and the weekly watchdog alarms on exactly this — check the `diveday-database-dump` project's last build log for the named refusal), or no dump has run since the 2026-08-15 bucket split. Start one by hand; do **not** reach for `s3://diveday-backups/dumps/`, whose contents are abandoned pre-split dumps of demo data (§2c) |
| `pg_restore` fails on ownership or grants | The dump is taken `--no-owner --no-privileges`; pass both on the way in too — the target branch's roles are not the source cluster's |
| A waiver renders but its integrity hash does not verify | Compare `waiver_templates.csv`'s `body` for that `template_version` against what the app is rendering — a restore that mixed a current template with an old record is the usual cause |
| `photos/` is short of what the CSVs reference | `fetchExportPhotos` dropped them silently (`src/lib/records/export.ts`). Check whether the blob objects still exist; if they do, re-run the export for that shop, if they do not, the document is gone and the incident is a data-loss incident |
| Export bundle is missing a table you expected | The table was never added to the export (`src/db/export/tables.ts` for the read, `src/db/export/shop-files.ts` for the file). Confirm against `EXPORT_FILE_NOTES` in `src/lib/records/export.ts` — a table absent there is absent from every historical bundle too |
| App still points at the old database after a cutover | `DATABASE_URL`/`DATABASE_URL_UNPOOLED` are read at boot in `src/db/client.ts`; changing them in Vercel requires a redeploy, not just a save |
| `cdk destroy` ran and you need the backups | They are still there — `RemovalPolicy.RETAIN` leaves **both** `DatabaseBackupBucket` and `DatabaseDumpBucket` behind on purpose. Re-adopt them by name (`backup-bucket-readoption` in [manual-actions.md](manual-actions.md)) or read them directly from the console |
