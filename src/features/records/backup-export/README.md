# backup-export

One full-shop backup bundle, and the two places it is allowed to go.

- **To the shop** — an S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, MinIO) under the
  shop's own credentials, weekly. The other half of the "your data is yours" promise: the on-demand
  export lets a shop leave; this makes sure the copy exists even if DiveDay disappears.
- **To DiveDay** — the private, versioned `DatabaseBackupBucket`, weekly, under one write-only
  uploader credential. Disaster recovery for the platform, and the runbook's §2 layer.

Same bundle, different readers. Neither substitutes for the other: the shop-owned copy covers only
shops that configured a destination and is under credentials DiveDay cannot use, and the
DiveDay-side copy is not something a shop can be handed.

Decision records: [20260804-shop-owned-backup-export](../../../../docs/architecture/decisions/20260804-shop-owned-backup-export.md)
and [20260812-platform-backup-runner](../../../../docs/architecture/decisions/20260812-platform-backup-runner.md).
Module shape: [20260730-feature-module-contracts](../../../../docs/architecture/decisions/20260730-feature-module-contracts.md).
Operational posture: [backup-and-restore runbook](../../../../docs/engineering/backup-and-restore-runbook.md)
(§2 and §2b).

## Owns

- The `shop_backup_destinations` and `shop_backup_deliveries` tables' lifecycles — save,
  disconnect, verify; begin/finish/list deliveries; which shops a weekly run still owes.
- The bundle: the existing full-shop export zip (`src/db/export/index.ts` → `src/lib/records/export.ts`,
  photos included) with the shop-wide `trips.ics` calendar document riding along. Assembled once
  in `bundle.ts` and shared by both runners, so the two copies of a shop's data are the same
  artifact and the runbook's restore procedure is correct for whichever one is at hand.
- The S3-compatible upload seam — AWS SigV4 request signing, PUT only, no SDK, sent over
  `publicOnlyFetch` (`src/features/platform/net/public-fetch.ts`).
  Path-style addressing for portability (R2, B2, MinIO); virtual-hosted for AWS S3 itself.
- **Both destinations a bundle may go to**, and nothing else: the shop's own bucket
  (`run-backup.ts`) and DiveDay's `DatabaseBackupBucket` (`platform-backup.ts`, the runbook's §2
  scheduled logical export). These are siblings, not variants — different credentials, different
  failure records, different reader. See the table at the top of `platform-backup.ts`.
- The idempotency rule: one succeeded scheduled delivery per shop per ISO week.
- The failure vocabulary: every refusal and upload failure is a recorded code on a delivery row,
  never a thrown crash and never a sentence (ADR 20260731-domain-layer-copy-leaks).

## Does not own

- The table *definitions*, which live in `src/db/schema/` (ADR-0005).
- What the export bundle contains — `src/db/export/index.ts` / `src/lib/records/export.ts` stay authoritative;
  this module reuses them byte for byte so the backup is the same tested artifact staff download.
- The iCalendar rendering (`calendar-sync`'s `feedDocument`) or its no-divers invariant.
- Route wiring (`src/app/api/cron/backup-export/`, `src/app/api/cron/platform-backup/`) and the
  staff settings UI (`src/app/shop/[shopSlug]/settings/export/` — the Backups half of the one
  data-out surface, ADR 20260806-one-data-out-surface), which import this module's `index.ts`.
- The bucket, its lifecycle rules, the write-only uploader IAM user, and the freshness watchdog
  that reads the bucket back — all `infra/lib/infra-stack.ts` (§11 and §19). This module can
  write a bundle; it deliberately cannot see one, because the uploader credential has no
  `ListBucket`.

## Public surface

Everything importable from outside is re-exported by `./index.ts`. Deep imports are a
`pnpm check:repo architecture` failure. Deliberately **not** exported: anything that returns a
plaintext secret access key — the credential is sealed on the way in (`src/lib/platform/secret-box.ts`)
and opened only inside `run-backup.ts`, at the moment of a signed upload.

## May import

`@/lib/**`, `@/db/**`, and other feature modules' `index.ts` (it uses `calendar-sync`'s).
Never `@/app/**`.

## Invariants

- **The secret access key never leaves the module.** No exported function returns it, the
  settings UI never receives it back, and no log line or delivery row carries it. Rotating a
  credential is the same gesture as connecting one.
- **Destinations are HTTPS, non-private hosts only.** The server is the party making this
  request, so a destination pointing at a loopback/link-local/private address is refused with a
  code before a row is ever written. The saved hostname is only a name: every upload checks the
  address the socket actually connects to, so a name that resolves (or rebinds) to a private
  address gets `network_unreachable` and no connection (issue #3267).
- **Idempotent per shop per ISO week.** A re-invoked cron skips shops with a succeeded scheduled
  delivery for the period. Every shop-owned delivery gets a unique object key (scheduled attempt
  number or manual delivery id), so an expired or overlapping upload cannot replace a newer
  bundle. The platform runner cannot read its bucket and always attempts a fresh bundle, relying on
  the deterministic date key to overwrite additively.
- **The platform uploader is write-only, and nothing here pretends otherwise.** No function in
  this module lists, reads, or deletes from `DatabaseBackupBucket`. Whether a bundle actually
  landed is answered by a different principal entirely (the watchdog in `infra/`), which is what
  keeps a leaked uploader key from being able to read a shop's exported waivers back out.
- **The platform scheduler keeps one progress checkpoint per shop.** Attempt time advances before
  upload, successful-upload time only after S3 accepts the PUT, and a lease prevents concurrent
  invocations from starting the same shop. Expired leases can be reclaimed after a crashed run.
  Least-recently-attempted shops go first so a deadline or repeated shop failure does not keep later
  shops behind it. This is scheduling fairness, not a promise every shop finishes in one period;
  each cron response and census still reports only that invocation's outcomes. The lease fences the
  database checkpoint only; deterministic S3 keys keep a late upload additive and recoverable.
- **Shop-owned failures are rows, not retries.** A failed delivery records its code and waits for
  the next weekly tick (or a manual run); nothing loops against a misconfigured bucket. A platform
  failure releases its scheduler lease so the next scheduled invocation can try again.
- **Demo shops are never due.** Their seeded destination names a bucket that does not exist, under a
  credential no key opens, so a scheduled run could only fail and page someone about a demo.
- **One shop's failure never blocks another's backup** — the cron isolates per-shop errors.
- **No divers in `trips.ics`** — it is `calendar-sync`'s shop-trips document, which never touches
  bookings; that module's own test asserts it.
- **Time goes through the clock** (`src/lib/time/clock.ts`), like everything under `src/features`.
