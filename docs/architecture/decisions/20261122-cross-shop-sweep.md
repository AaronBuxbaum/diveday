# 20261122-cross-shop-sweep — Find cross-shop leaks with a runtime sweep, not row-level security

- **Status:** Accepted
- **Date:** 2026-11-22

## Context

The worst bug here is one shop seeing another's divers, bookings, medical answers or money. Agents
write the code and nobody reads all of it, so tests on some functions and a text scan of staff pages
(`scripts/check-tenant-gates.mjs`) miss the function nobody tested. Aaron accepted no database-level
lock between shops for now ([guardrails.md](../../engineering/guardrails.md), hole 6).

## Decision

`src/db/platform/cross-shop.sweep.test.ts` builds two shops in one PGlite: A is the seeded demo shop
and B is minted by `createDemoShop`. The fixture (`src/test/cross-shop/fixture.ts`)
writes a `LEAK-A-<n>` marker into A's names, notes and medical text and collects every primary
key of A's rows. Discovery parses `src/db` with `oxc-parser` (a devDependency; runtime source text
loses the parameter types). Every exported function whose first parameter is `db` or `tx` either
takes a shop and is called, or says why it takes none (`no-shop-ok: <why>`; one that trusts its
caller to have checked an id takes the shop instead). Anything else fails.

The fixture fills arguments by name and type. A function it cannot fill, or whose answer needs a
state the demo shop is not in, gets a **scene** (`src/test/cross-shop/scenes/<folder>.ts`): it
arranges rows in A, then lists typed calls, handed A's ids and made by both shops. An id of A's that only A's call carries fails.

Each call is made in a savepoint that is always rolled back:

- **As B with A's ids** it fails when its answer, at any depth, holds one of A's keys or a marker,
  when it changed or locked A's rows, or when it left B a row pointing at A's. A throw or an empty
  answer passes.
- **As A it must reach A's rows**: return or change A's data, answer differently from B, or lock A's
  rows. `refused` is for a function that only refuses, `read` for one that returns a closure or
  class, `takesNamedLock` for one that only takes an advisory lock.

Planted leaky and safe functions prove the oracle sees.

## Alternatives considered

- **Row-level security**: Postgres refuses the foreign row whatever the query says. It needs a
  session variable on every connection, policies on every table and a second role for jobs that walk
  every shop, and the sweep finds most of what it would stop. Revisit before the first shop that is
  not a friend.
- **A banked count of functions not yet checked** (until 2026-12-25): it let 537 functions pass
  unproven, and merges collided on it.

## Consequences

A new database function that leaks is caught on the pull request that adds it;
one the fixture cannot fill brings its scene with it. The sweep cannot see leaks in routes, server
actions and features that skip `src/db`, a count or flag computed over another shop's rows, a join
that returns a value neither marked nor keyed, a branch no scene arranges, or a query hidden behind
a guard that refuses first.
