# 20270102-site-analytics-in-our-database — Count visits, their sources and their outcomes in our own database

- **Status:** Accepted (Aaron Buxbaum, 2027-01-02, asked for useful information about users, performance and marketing)
- **Date:** 2027-01-02
- **Amends:** [20270102-usage-counts-in-our-own-logs](20270102-usage-counts-in-our-own-logs.md)

## Context

Visits and speed were log lines nobody read, and nothing recorded where a visitor came from or what the
visit led to. Some addresses are credentials, the public privacy page says what is counted, and the app
must count the same on Vercel and on AWS.

## Decision

- **Two tables.** `site_visits` holds one row per page opened, call or email link tapped, demo entered,
  set-up request and online booking. `page_speeds` holds one row per speed report. Both are kept 400 days.
- **A page is stored as its shape** (`/s/[shop]/trips/[id]`), never as its address, so no token or record id
  reaches a row; a course or site slug does. A shop's page also stores the shop's slug; a demo shop's pages are filed as `demo`.
- **A visitor is a code for one UTC day**: an HMAC of network address and browser under a key derived from
  `AUTH_SECRET` and the date. No cookie, no stored address, no link to a person. An outcome recorded by the
  server gets the same code, which is how a set-up request is credited to where its visitor came from.
- **Source** is the link's `utm_source` and `utm_campaign`, else the linking site's host, else direct.
- **Place** is the browser's time zone, which needs no header from a host.
- **Robots and the founder's own browsers are left out**, the latter by the `/api/demo/quiet` cookie.
- **`/platform/analytics`** reads it, for the founder alone. The Monday digest carries visitors by source.

## Alternatives considered

- **PostHog, Plausible or Google Analytics.** More features, but a third party on pages whose address is a
  credential, a script blockers stop, and no join to our own set-up requests and bookings.
- **Querying the logs.** No page could show it without an AWS query per view, and logs expire sooner.
- **A lasting visitor id.** It would show returning visitors, at the price of a cookie and a consent banner.

## Consequences

- A returning visitor counts once per day, and people sharing a network and browser version count as one.
  The numbers compare weeks; they are not a census.
- Every page opened writes a row, so visits keep the database awake. At this traffic that costs nothing
  noticeable. Revisit with daily roll-ups when a period's read takes over a second.
- Leaving is cheap: a vendor's client replaces `SiteVisits`, and the tables drop.
