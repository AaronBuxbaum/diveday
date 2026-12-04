# 20261204-staff-alerts-follow-the-person — Staff turn alerts on once per phone, and follow the departures they crew

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

[20260804-manifest-web-push](20260804-manifest-web-push.md) made Web Push a per-departure opt-in:
a captain tapped "Wake this phone" on each manifest. The missing-diver, stale roll-call and
manifest-changed pushes reached only devices someone had remembered to turn on for that boat,
which was often nobody ([#5026](https://github.com/AaronBuxbaum/diveday/issues/5026)).

## Decision

- **One switch per device per shop**, "Alerts on this phone", on Me → Email and in the manifest's
  "On this phone" group. `push_subscriptions` is unique on `(shop_id, endpoint)` and carries no
  trip.
- **Who follows a departure is derived at send time**: a device whose person crews it
  (`trip_assignments`) or holds the owner role, while that person is live in the shop, has an
  active login and still holds a staff role. A roster change moves the alerts with it; nothing is
  stored per trip.
- **Coalescing stays per device**: one manifest-changed push a minute, claimed by the UPDATE that
  sends it. A device following two boats that both change inside one minute gets one push; the
  open page's stream and interval still refresh the other.
- **Retention measures from `confirmed_at`**, which the switch refreshes on every page that shows
  it, so a phone in use keeps its alerts and one left in a drawer is pruned after the same 30 days.
- The migration drops the per-trip rows; each staffer turns the switch on once.

## Alternatives considered

- **Keep per-trip rows as a stored "following" set**, written when crew is assigned. Rejected: a
  second copy of the roster that every crew writer would have to keep in step.
- **Every staff device follows every departure.** Rejected: a divemaster off for the week would be
  woken by boats they are not on.

## Consequences

- A manager who is not crewing and is not an owner no longer hears about a departure by opening
  its manifest; they crew it, or an owner hears.
- The first-sign-in prompt on a phone is not built; the switch lives where the staffer's own
  settings are.
