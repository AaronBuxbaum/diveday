# 20261223-platform-health-page — One page says whether the platform is all right

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

Nine things about DiveDay's own operations each lived somewhere else: the dump in S3, the restore drill and scheduled workflows in GitHub Actions, alarms in CloudWatch, errors in Sentry. Alerts cover a break. Nothing covered a check that had quietly stopped, and the restore drill waited through two monthly runs before anyone saw it (issue #5123).

## Decision

- **One page, `/platform`**: a green or red mark and a date for each signal and for each scheduled job. The founder's Monday digest links to it.
- **One reader.** It opens only for a live staff session whose account has confirmed its email and whose address is `FOUNDER_DIGEST_EMAIL`. Everyone else gets a 404. There is no platform-admin role: that would be a second kind of authority in a system where every other permission belongs to a shop.
- **A weekly read, stored.** `/api/cron/platform-health` runs Mondays at 11:04 UTC, just before the digest, and keeps one row per signal in `platform_signals`. `cronRoute` records each scheduled job's last good run in the same table. The page makes no outside call.
- **Unknown is red.** A missing credential, a failed read, no record at all, and a reading older than eight days each say which they are. None shows as green.
- **Read-only credentials, one per service.** GitHub and Sentry each get a narrow token set by hand; run history needs none, because the repository is public. AWS gets its own user that reads CloudWatch alarm states and metrics.
- **No key in Vercel reaches the dump bucket.** The weekly freshness check already lists it from inside AWS, so it logs the day of the newest sound dump as the metric `DiveDay/Backups NewestDumpDay`, and the page reads that. The date can be a week behind, so a dump counts as late after ten days.

## Alternatives considered

- **Listing the dump bucket from the app.** Simpler, but the bucket was split off so that no credential in Vercel has any grant on it.
- **Reading everything when the page opens.** Fresher, but it puts eight outside calls behind a page load and spends GitHub's anonymous rate limit.
- **A dashboard in CloudWatch or Sentry.** Neither can see the other, or GitHub.

## Consequences

Setting `FOUNDER_DIGEST_EMAIL` turns on both the digest and the page. A new scheduled job appears on the page by itself, from `config/crons.json`. Alarms and incidents still page through their own channels; this page is the weekly look, not the alert.
