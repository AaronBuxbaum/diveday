# #4837 drill: isolated scheduler and writer fence (DRAFT)

For review only. Nothing here has been deployed or run against Neon, Vercel or AWS. Written and checked locally against `d4fa17b`.
A pass does not lift the production stop in `docs/engineering/backup-and-restore-runbook.md`.

| File | Runs on |
| --- | --- |
| `drill-scheduler.ts`, `drill-cron-entry.ts`, `drill-origin.ts` | a nonproduction AWS account |
| `01-setup-writer-a.sql` | original branch, before A is built |
| `02-evidence.sql` | both branches, before and after every step (read-only) |
| `03-fence-writer-a.sql` | original branch, then restored branch |
| `04-admit-writer-b.sql` | restored branch only |
| `05-hold-inflight.sql` | original branch, for the in-flight test |

## Before starting

- Run from a checkout of the revision under test, with this folder copied into its `scripts/`: the Lambda bundles that checkout's dispatcher.
- Use an AWS account that does not hold DiveDay production. The stack refuses `dive.day` hosts, but cannot recognise the live account number.
- Set the isolated project's `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) to `drill_writer_a` on database `diveday_drill`. **The Neon integration's own variables use the admin role, which this fence does not stop.** Check every Neon-added URL variable.
- Keep the admin URL off Vercel. Use its direct host, without `-pooler`.
- First try 01 and 03 on a spare Neon branch. Whether Neon's admin role may end another role's sessions is unconfirmed. If it may not, 03 fails and the drill stops there.

## Order

1. Run 01, set A's password, allow login, then build and deploy A.
2. Deploy the scheduler, disabled (command below). Copy its secret into the project's `CRON_SECRET` and redeploy A.
3. Run 02. Deploy the scheduler with `drillState=ENABLED`. After a firing, run 02 again: `newest_check` must have advanced, with a matching `drill_schedule_fired` and a `cron_dispatch` status 200 in the Lambda log. Nobody may invoke the Lambda or route by hand.
4. Record G0 and the restore point. Edit the end time on A in the staff form, save the offline copy, go offline and queue the mark. Run 02.
5. Create the restored branch from that point. Confirm its endpoint ID in the Neon console, connect to that endpoint, and run `update drill.marker set branch = 'B';`. Run 02 on both: the original must still say A.
6. In-flight test: open 05 on the original branch and, once it says "Holding", run 02 for a fresh `newest_check`. Wait for a waiting writer, then run 03 with `expect_branch=A` within 60 seconds. Type `ROLLBACK;` in the 05 window. `newest_check` must still match that reading.
7. Run 03 on the restored branch with `expect_branch=B`.
8. Redeploy the scheduler with `drillState=DISABLED` and `drillStopLambda=true`. Wait at least 465 seconds (120 queued + 345 running) and check the log is quiet.
9. Probe A's immutable URL, pooled and direct logins as A, and a rollback to A. Each must fail **at the database login** (a Vercel 401 is not evidence). Run 02 on both branches: no change.
10. Only now run 04, set B's password, allow login, and deploy B with the same `AUTH_SECRET` and offline sync paused.
11. Edit a different end time on B in the staff form, confirm G0, GA and GB all differ, unpause, and finish the queued-mark checks.

If any step fails, stop. Do not admit B.

## Scheduler command

    npx cdk deploy --app "npx tsx scripts/drill-4837/drill-scheduler.ts" \
      -c drillAccount=<12 digits> -c drillOrigin=https://<isolated host> -c drillState=DISABLED

Clean up with `cdk destroy` and the same arguments. The secret may stay in its recovery window.

## What this does not cover

- A stopped role fences the database only. Email, SMS, payments and file storage need their own keys unset.
- `drill_writer_b` is a member of A's role, because B's build must be able to migrate A's tables.
- 03 watches for ten quiet seconds. Repeat 02 later to show it stayed at zero.
- `rate(5 minutes)` is for the drill; production runs this job once a day.
