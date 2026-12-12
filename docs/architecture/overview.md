# Architecture overview

## Shape

A single full-stack **Next.js 16** app (App Router, React 19, TypeScript strict). Server
components by default; client components only where interactivity demands it. No separate API
service until something other than the web app needs one ([ADR-0001](decisions/0001-nextjs-fullstack.md)).

## Stack

| Layer | Choice | Why (ADR) |
| --- | --- | --- |
| Framework | Next.js 16 (App Router) | [0001](decisions/0001-nextjs-fullstack.md) |
| Language | TypeScript, `strict` | [0001](decisions/0001-nextjs-fullstack.md) |
| Styling | Tailwind 4 + semantic CSS tokens | [0004](decisions/0004-design-tokens.md) |
| Database | Postgres via Drizzle ORM; PGlite in dev/test, Neon in production | [0005](decisions/0005-database.md), [20260718 Neon](decisions/20260718-vercel-neon-hosting.md), [20260718 Drizzle beta](decisions/20260718-drizzle-v1-beta.md) |
| Hosting | Vercel (Git integration, preview deploys) | [20260718 hosting](decisions/20260718-vercel-hosting.md) |
| Analytics | Vercel Analytics via `@vercel/analytics` | [20260718 analytics](decisions/20260718-vercel-analytics.md), [20260827 beforeSend patch](decisions/20260827-analytics-beforesend-is-a-pnpm-patch.md) |
| Auth | better-auth credentials, pending second-factor proof, DB-backed sessions, proxy gating | [20260824](decisions/20260824-migrate-staff-auth-to-better-auth.md), [pending sign-in](decisions/20261026-pending-sign-in-challenge.md) |
| Transactional email | AWS SES (`@aws-sdk/client-sesv2`) behind `src/lib/messages/notifications/` | [20260803 SES sole provider](decisions/20260803-ses-sole-email-provider.md) |
| Offline manifests | Encrypted IndexedDB snapshot + data-free service-worker shell | [20260718 offline manifests](decisions/20260718-offline-manifest-snapshots.md) |
| Payments | Stripe Connect (Standard) behind `src/lib/money/payments/`; each shop brings its own account. Imported payment/receipt history stays outside live orders and is explicitly labelled as unverified source evidence. | [20260719 Stripe Connect](decisions/20260719-stripe-connect-orders.md), [20260816 imported evidence](decisions/20260816-imported-payment-history-is-evidence.md) |
| Personal computer files | Inert person-scoped history; official `@garmin/fitsdk` server adapter and bounded XML/CSV parsers | [20261115 personal evidence](decisions/20261115-personal-computer-evidence.md), [20261115 FIT adapter](decisions/20261115-fit-personal-history.md) |
| Marine outlook | Open-Meteo Marine API behind `src/lib/sites/marine-forecast.ts` | [20260718 marine outlook](decisions/20260718-automated-marine-outlook.md) |
| Claude assists | Anthropic API via `@anthropic-ai/sdk` behind `src/lib/ai/claude/`, run through `runAssist` in `src/features/ai/assists/store.ts`; dark without a key | [20261018 Claude assists](decisions/20261018-claude-assists.md) |
| Lint/format | Biome | [0002](decisions/0002-toolchain.md) |
| Unit tests | Vitest + Testing Library, MSW for real fetch boundaries; coverage-v8 floors on the safety files, fast-check rule tests, breakage drills on changed money and safety lines | [0002](decisions/0002-toolchain.md), [20260719 MSW scope](decisions/20260719-msw-offline-sync-only.md), [20261015 coverage floors](decisions/20261015-coverage-and-mutation-testing.md), [20261122 breakage drills](decisions/20261122-diff-mutation-testing.md), [20261122 property tests](decisions/20261122-property-tests-with-fast-check.md) |
| E2E tests | Playwright flows + reg-suit visual regression (the axe scans were removed 2026-10-24) | [0002](decisions/0002-toolchain.md), [20260729 reg-suit](decisions/20260729-reg-suit-visual-regression.md), [20260719 MSW scope](decisions/20260719-msw-offline-sync-only.md), [20260801 axe scans](decisions/20260801-axe-core-playwright-a11y-scans.md) |
| Package manager | pnpm | [0002](decisions/0002-toolchain.md) |

⚠️ Next.js 16 differs from most training data — read the guides in `node_modules/next/dist/docs/`
before writing framework-touching code (see AGENTS.md).

## Layout

```
src/
  app/          # routes, layouts — App Router. Keep route files thin.
  features/     # 23 areas; each concept is one file or a folder with an index.ts door
  lib/          # shared domain logic and helpers, including framework/IO adapters.
  db/           # schema/ (source of truth), client.ts (getDb seam), queries, seed
  components/   # shared UI components, token-styled
  i18n/         # locale negotiation and the diver/staff message bundles
  test/         # test setup
drizzle/        # generated SQL migrations — committed, never hand-edited
e2e/            # Playwright functional and visual specs
docs/           # the knowledge base (see docs/README.md)
.agents/skills/ # provider-neutral agent playbooks (new-feature, verify, design-review, …)
.claude/        # Claude-specific agents and settings
scripts/        # dev utilities (screenshots, etc.)
```

Single app at repo root — no monorepo until a second deployable exists
([ADR-0003](decisions/0003-repo-structure.md)).

**Dependency direction:** one way — `app/ → features/ → lib/`+`db/`. `app/` may import anything
below it; a feature module may import `lib/` and `db/`; `lib/` and `db/` import none of the three
above them. Domain logic goes in `lib/` (or a feature module) where Vitest can reach it without a
browser. `pnpm check:architecture` enforces every arrow.

**Feature areas** ([20261121-feature-areas](decisions/20261121-feature-areas.md), amending
[20260730-feature-module-contracts](decisions/20260730-feature-module-contracts.md)):
`src/features/` holds 23 area folders named for parts of the shop (`bookings`, `boarding`, `gear`,
`money`, …; `platform` is the plumbing), each with a `README.md` saying what it owns, what it does
not, and its invariants. A concept in an area is one file (`gear/bench-note.ts`) or, when it has
several files, a folder whose `index.ts` is its door (`day/today/`). From outside a concept,
`@/features/<area>/<concept>` is the only importable form; deep imports fail the check, so
internals are free to move. Tables still live in `src/db/schema/` (a feature owns its rows'
lifecycle, not their definition), and routes still live in `src/app/`.

## Settled shape decisions

Rulings from the 2026-07-19 simplification audit (executed and closed 2026-07-20). They read like
obvious cleanup targets and are not — do not re-litigate them without new evidence:

- **The diver's trip page and the staff trip page stay separate pages** (`/s/<slug>/trips/[id]` and
  `/shop/<slug>/trips/[id]`). Public booking view and staff ops view have different audiences and
  different failure modes; merging them into one role-branched page trades a real safety boundary
  for a smaller file count. Navigation directness was fixed instead — staff trip cards link straight
  to their own `/trips/[id]`.
- **Public shop routes are a namespace, not an allowlist.** Everything a diver reads lives under
  `/s/<shopSlug>` and every path string comes from `src/lib/public-site/public-routes.ts`; `/shop/**` is staff
  without exception (ADR
  [20260803-public-shop-namespace](decisions/20260803-public-shop-namespace.md)). The old
  `isPublicShopRoute` allowlist — a matcher with reserved-segment carve-outs so a course slug could
  not impersonate a staff page — is gone with it. Add a diver surface under `/s`, never by opening a
  hole in `/shop`.
- **PGlite isolation is explicit.** `src/test/db.ts` hydrates migrate-once snapshots.
  Use the existing per-file transaction-isolated helper where its contract fits; independent
  instances remain available for tests that need them. See [testing](../engineering/testing.md).
- **The `src/lib` dive-site helpers stay split** (`dive-site-media` / `-map` / `-landmarks`) —
  small, live, single-purpose; consolidating them is churn without payoff.
- **Superseded ADRs are retained**, never deleted — see [decisions/README.md](decisions/README.md).

## Deferred decisions

Write the ADR when the milestone forces the choice — not before. Leading candidates recorded so
future agents start from context, not from scratch:

| Decision | Needed by | Leading candidates |
| --- | --- | --- |
| E-signature approach | M3 | In-house typed consent now; vendor adapter later ([20260718](decisions/20260718-waiver-signature-retention.md)) |
| Payments | M7 | Stripe Connect (Standard), settled: [20260719](decisions/20260719-stripe-connect-orders.md) |
| Phone-to-phone manifest sync | none yet | QR-paired WebRTC, proposed and unbuilt ([20260727](decisions/20260727-p2p-manifest-sync-i4pf0w.md)) |

## Cross-cutting rules

- **Multi-tenant from M1**: every domain table carries the shop's id.
- **Time is zoned**: trips happen at physical places; store UTC + IANA timezone, format via
  `src/lib/time/format.ts` only.
- **Safety-critical surfaces** (manifests, medical flags) prefer boring, explicit code and
  exhaustive tests over cleverness.
- **External capabilities live behind a seam**: every vendor or third-party API sits behind a small
  interface in `src/lib/<capability>/`, selected by env var and zod-validated at the boundary, so
  features stay fully testable with zero infrastructure and no vendor SDK or HTTP call ever appears
  outside its seam directory. A new seam gets an ADR (see the email, payments, and marine-outlook
  rows in [Stack](#stack)).
