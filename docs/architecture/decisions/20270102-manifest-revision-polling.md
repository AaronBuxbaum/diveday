# 20270102-manifest-revision-polling — Ask whether a manifest changed, instead of holding a connection open

- **Status:** Accepted 2027-01-02 (Aaron Buxbaum chose pay-per-request AWS hosting, with this change first)
- **Date:** 2027-01-02

## Context

Hosting is moving to pay-per-request AWS ([#4219](https://github.com/AaronBuxbaum/diveday/issues/4219)).
Each open boat screen held an event stream all day, fed by one Postgres `LISTEN` connection per
server process. A classic Lambda function serves one request at a time, so each stream would hold one
to itself. Lambda Web Functions share an instance between requests, but still end every request within
15 minutes, and each instance would need its own `LISTEN` connection, which a connection pooler cannot
carry.

A manifest page is open for a whole dive day and hears about 100 changes. It must also keep the copy
saved on the device current: that is what the captain has after signal dies.

## Decision

- **`manifest_revisions` holds one counter per departure.** `publishManifestEvent` adds one after the
  write commits. It never throws: the mark is already saved.
- **An open manifest asks `GET /api/trips/[id]/manifest-revision` every five seconds** and re-reads
  when the number moves. The answer is a number, never a roster, and every ask checks live staff roles.
- **A hidden page still asks, once a minute.** It must not stop: a hidden page is still refreshing
  the saved copy.
- **A failed ask keeps the last number**, so a change made during a dead spot is noticed on the next
  answer.
- The five-minute refresh, the refresh on signal or focus, and Web Push
  ([20260804-manifest-web-push](20260804-manifest-web-push.md)) stay as they were.
- The freshness label still reads the saved copy's own age.

This replaces the stream, its `LISTEN` connection, its viewer ceiling and their runbook.

## Alternatives considered

- **API Gateway WebSockets** — instant and cheap per message, but adds a connection registry and a
  second authenticated entry point to save five seconds.
- **Keep the stream on Lambda Web Functions** — instant and about as cheap, but every screen
  reconnects each 15 minutes and every instance holds a direct database connection.
- **Always-on container** — about $25 a month and a server to run.
- **Pusher or Ably** — $49 a month for connections, the one thing this workload has many of.
- **Only the five-minute refresh** — too slow for two people counting heads at once.
- **Reading change times from existing tables** — a manifest changes through many tables; one of them
  missed is a silently stale screen.

## Consequences

Another device's change appears in up to about five seconds instead of at once.

Ten screens for eight hours a day make about 1.7 million small requests a month, roughly $2 on
Lambda. A page left open keeps Neon awake, as the stream did.

`manifest_events.revision_unwritten` is the line that says a change was saved but not signalled; it
pages, and screens catch up on their five-minute refresh.

**Revisit** if the asking costs more than $20 a month, or a crew reports five seconds as too slow.
WebSockets would then replace the client hook and the counter's reader; the publishing calls stay.
