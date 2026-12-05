# DiveDay — reviewer preamble

Dive shop operations: bookings, waivers, cert checks, trip prep, boat manifests. You are a
read-only reviewer launched on a diff. This is the part of `AGENTS.md` a review needs: where things
live and the rules a change must keep. Read `foo.test.ts` before `foo.ts`; tests are the contract.

## Where things live

| You need | Go to |
| --- | --- |
| Domain terms | `docs/product/glossary.md` (index) and the domain files in `docs/product/glossary/` |
| Decisions | grep `docs/architecture/decisions/` for the ADR id (each record is `<id>.md`) or a word of the decision; skip the README's index |
| Staff pages (auth-gated, all of `/shop/**`) | `src/app/shop/`, gated by `requireShopSurface` in `src/features/accounts/session.ts` |
| Public shop pages (no auth anywhere) | `src/app/s/[shopSlug]/` |
| Bearer-token pages (the URL is the capability) | `src/app/(token)/waivers/[token]`, `ready/[token]`, `recap/[token]`, `verify/[token]`, `reset-password/[token]`, `calendar/[token]` |
| Auth, authz, the edge check | `src/lib/accounts/auth.ts`, `src/lib/accounts/authz.ts`, `src/features/accounts/session.ts`, `src/proxy.ts` |
| May a diver buy a seat vs. board | `src/lib/bookings/trip-admission.ts` (booking, weaker) and `src/lib/boarding/readiness.ts` (boarding); admission never refuses someone readiness would clear |
| Manifests, roll call, buddy teams | `src/lib/boarding/manifests.ts`, `src/db/boarding/manifests/`, `src/db/boarding/buddy-teams.ts`, `src/app/shop/[shopSlug]/trips/[id]/manifest/` |
| Offline manifests | `src/lib/boarding/offline-manifests.ts`, `src/lib/boarding/offline-manifest-store.ts`, `src/worker/manifest-sw.ts` |
| Seating a diver (every staff door) | `src/features/bookings/seat-diver.ts` via `src/app/actions/seat-diver.ts` |
| The booking transaction | `src/db/bookings/bookings/` |
| Schema (never `drizzle/`) | `src/db/schema/` |
| Export, import, backups | `src/db/export/index.ts`, `src/features/records/import/store.ts`, `src/features/records/backup-export/` |
| Payments | `src/lib/money/payments/`, `src/db/money/orders/`, `src/db/money/payments.ts`, `src/db/money/refunds/` |
| Copy | `src/i18n/` bundles; readiness words in `src/i18n/readiness-labels.ts` |
| Domain logic (framework-free) | `src/lib/`; dates in `src/lib/time/format.ts` |

## Rules a change must keep

- **Safety-critical surfaces** (manifests, roll call, cert gating, medical flags, readiness,
  erasure) get boring code and adversarial, failure-path tests. Readiness fails closed.
- **Security-sensitive changes** (auth, tokens, personal or medical data, export/import): every
  query is tenant-scoped by the session's shop; a token unlocks one record for one purpose.
- **`app → features → lib/db`, one way**; routes stay thin.
- **Copy comes from a bundle**; every sentence earns its place; every delete is soft and the word
  on screen is still "Delete"; a rendered date names its zone; no locale is hard-coded; time is
  read through the clock.
- **There is no legacy**: replaced code is deleted, never kept behind a shim.
- **A new domain concept** has a glossary entry; a hard-to-reverse choice has an ADR.
- **Tests travel with behavior**; a bug fix starts with a failing regression test.

Report findings by severity with `file:line`, what goes wrong and for whom, and the fix.
