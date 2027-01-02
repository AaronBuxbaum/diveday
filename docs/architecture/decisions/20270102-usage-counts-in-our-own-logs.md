# 20270102-usage-counts-in-our-own-logs — Product events and page views are counted in our own logs, not by Vercel

- **Status:** Accepted (Aaron Buxbaum, 2027-01-02, asked what still needs Vercel itself)
- **Date:** 2027-01-02
- **Supersedes:** 20260718-vercel-analytics and 20260827-analytics-beforesend-is-a-pnpm-patch, both deleted
- **Amends:** [20260723-event-instrumentation](20260723-event-instrumentation.md): the event list stays, its destination changes

## Context

`@vercel/analytics` and `@vercel/speed-insights` work only on a site Vercel serves, and hosting is moving
to AWS. Both already had a second copy on AWS: the `/api/vitals` beacon writes one line per visit with the
page and its speed, and CloudWatch RUM holds countries and devices
([20260806-cloudwatch-rum-and-vitals](20260806-cloudwatch-rum-and-vitals.md)). Only the typed product
events had nowhere else to go.

## Decision

- `trackEvent` writes one `product.<event>` log line. It cannot fail or wait, so callers call it plainly.
- The line carries no page address. Some addresses are credentials, and the old destination read the address
  for itself, which needed a patch to the package to redact.
- Both packages, the patch and their host in the content security policy are removed.

## Alternatives considered

- **Keep both until the move.** Two clients on every page, for numbers that stop on the day of the switch.
- **Another analytics vendor.** An account and a script for questions the logs already answer.

## Consequences

- Vercel's dashboard stops counting. Page views are the `web_vital.reported` lines and events the
  `product.` lines, both read in CloudWatch Logs Insights.
- Lost: where a visitor came from, and unique visitors per day. The set-up form and the demo still record
  their own source in the database.
