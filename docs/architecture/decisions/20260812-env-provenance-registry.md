# 20260812-env-provenance-registry — One registry says who produces each environment value, and nothing merges

- **Status:** Accepted
- **Date:** 2026-08-12
- **Supersedes:** nothing. Amends the environment-distribution half of
  20260805-cdk-minted-credentials.

## Context

DiveDay's configuration has two producers — the CDK stack (which mints IAM credentials and names
ARNs and ids) and third-party consoles (Stripe, Neon, Meta, the read-only usage tokens) — and four
destinations: the generated `.env.local` a dev run reads,
Vercel Production, GitHub Actions, and named AWS CLI profiles.

Until now none of that was written down in one place. The facts were spread across four files that
nothing kept in agreement:

| Fact | Where it lived |
| --- | --- |
| which keys exist | `.env.example` |
| which the stack produces | `envValues` in `infra/lib/infra-stack.ts` |
| which a local file may override | three hand-maintained `Set`s in `scripts/distribute-env.mjs` |
| which may legitimately be absent | seven hand-written skip cases in `scripts/check-env.mjs` |

`scripts/distribute-env.mjs` then **merged** the stack's document into whatever `.env.local` already
contained, letting the file win for any key outside its `stackManaged` set. That set named the SNS
*topic ARNs* the stack writes but not the IAM pairs minted beside them, so `PLACES_AWS_ACCESS_KEY_ID`
fell through: a value typed onto that line once was pinned, and every later `pnpm infra:deploy` read
the real credential out of Secrets Manager and discarded it, leaving a file that looked correct.

It did not stay local. `scripts/infra-deploy.mjs` rendered `.env.vercel` from the freshly merged
`.env.local` rather than from the secret, so the hand-typed key was carried into Vercel Production by
the import step and re-confirmed on every deploy. The deployed address type-ahead spent a week
answering every keystroke with `UnrecognizedClientException` — a 403 from a service whose credential
was sitting right there in the environment (#458, #460).

## Decision

**One registry, `config/env-registry.mjs`, states for every key who produces it, which destinations
carry it, and what being absent costs.** Everything else derives from it, and nothing merges.

- **Provenance is one of three values.** `stack` (the CDK mints or names it), `derived` (computed
  from `APP_SECRET_SEED` by HKDF), `manual` (no system can mint it — a human pastes it).

  It was four until 2026-08-13. `constant` held DiveDay's own checked-in identifiers, and the
  amendment below removed it: a value this repository already knows is not configuration, and
  carrying it to the deployment anyway is a round trip that can corrupt it.
- **`.env.manual` is the only file a human edits.** It holds exactly the `manual` keys. Blank is a
  supported state for all of them, and `pnpm check:repo env` prints what is unset and what each one
  switches off — the reasons that used to be skip cases in that script are now `absent:` rows.
- **`.env.local` is generated** from the stack's document plus `.env.manual`, and overwritten on
  every deploy. `.env.vercel` and `.env.github` are generated from the same two sources — never from
  another target file.
- **A stack-produced key in `.env.manual` is refused**, not ignored, by both the distributor and
  `pnpm check:repo env`. There is no local override for a minted credential: an IAM access key is not a
  preference, and a private copy is a stale copy waiting to happen. Refusing rather than dropping it
  matters because a silently discarded value is exactly what hid the original bug.
- **`.env.example` is generated** from the registry and committed, because the stack reads it at
  synth (`readEnvExample()`) to build the credentials secret and a self-hoster reads it to see what
  exists. `pnpm check:repo env` fails when the committed copy has drifted.

## Consequences

- The merge is gone, and with it the whole category. There is no precedence rule to reason about
  because two files cannot claim the same key: a test asserts no key is both `manual` and
  stack-produced.
- `.env.local` leaves the production path. A value on a workstation can no longer reach Vercel.
- Adding a variable is one edit. Forgetting to teach the distributor or the checker about it is no
  longer possible, which is the specific failure this replaces.
- **Editing `.env.local` no longer does anything durable** — the next deploy overwrites it. Anyone
  used to putting a Stripe key there must move it to `.env.manual`; `pnpm infra:deploy` performs that
  migration once, automatically, by lifting the manual values out of an existing `.env.local`.
- `pnpm check:repo env` stopped being a gate on a complete `.env.local` and became a report on
  `.env.manual`. That is a deliberate weakening: every manual value is legitimately absent (a local
  run has no Stripe account and no Neon database), so the old failure mode could only be sustained by
  the skip list that kept growing. What is fatal now are the two structural invariants —
  `.env.example` matches the registry, and `.env.manual` speaks only for manual keys.
- The registry is plain `.mjs`, not TypeScript, because all three consumers must import it: the
  `scripts/*.mjs` tooling runs under bare `node`, `infra/` is a separate CDK app with its own
  tsconfig, and `src/` is the Next application. Inference from the exported literal gives types
  without a second declaration to keep in sync.
- Done as an amendment, 2026-08-13 (see below): the `constant` values moved out of this surface.

## Amendment, 2026-08-13 — the `constant` provenance is removed

The original decision left five checked-in constants travelling as environment variables and noted
that they belonged as compiled defaults instead. Issue #517 turned that from tidiness into a
production failure.

`SES_FROM_EMAIL` is `DiveDay <noreply@ses.dive.day>`, which contains a space and therefore had to be
written quoted in every generated file. The scripts that read those files each carried their own
copy of a three-line dotenv parser and none of them stripped quotes, so the sender reached Vercel
with `"` characters inside the value. SES read a display name with no address after it and refused
**every** outbound email, for an unknown stretch, while local dev, CI, and the entire test suite
stayed green — Next.js reads `.env.local` through a real dotenv parser, which unquotes.

The parser is fixed (`scripts/dotenv.mjs`, one implementation, both directions). But the deeper
point is that the value should never have made the journey. So:

- `APP_HOST`, `SES_FROM_EMAIL`, `STRIPE_CONNECT_CLIENT_ID` and `NEXT_PUBLIC_SENTRY_DSN` are now
  module constants beside the code that reads them, resolved through `src/lib/platform/configured.ts`.
  Their variables survive only as overrides for a fork, a staging deploy, or a self-hosted instance.
- `REG_SUIT_GITHUB_CLIENT_ID` is inlined in `regconfig.json`. The application never read it.
- The `constant` provenance is gone rather than left empty, along with `constantValue()`. Machinery
  with no members cannot be tested, and untested branches in the deploy pipeline are what this ADR
  exists to prevent.

**Override semantics are deliberate and are not `||`.** Absent means the compiled default; set and
non-empty means that value; set and **empty** means explicitly off. The last case is load-bearing:
`pnpm e2e:build` runs `DATABASE_URL= NEXT_PUBLIC_SENTRY_DSN= next build` to switch those off, and a
`||` fallback would hand back the real Sentry DSN and start reporting from the test suite.

One behaviour changed as a result: a deployment that never set `APP_HOST` used to render
bearer-token links relative, and now resolves DiveDay's own origin. `checkPublicHost` still validates
the result, so a malformed override still fails the boot rather than mis-linking.

The rule this leaves is simpler than the four-way split it replaces: **the registry is for values
that genuinely come from somewhere else.** A value this repository knows does not belong in it.

## Amendment, 2026-11-03 — every key the code reads has a row, and every group names its seam

The registry held only values that come from somewhere else, so the keys nobody supplies lived in an
exemption list inside `scripts/check-env-reads.mjs`, and a reader of the registry could not see them
(issue #2778). They are rows now, under three provenances that go to no target: `override` (a value
compiled into the code, its variable a fork's override: the origin, the SES sender, the Connect
client id, the Sentry DSN and the cron monitor slugs), `platform` (Node, Next, Vercel, GitHub
Actions; left out of `.env.example`) and a widened `harness` (the test and dev switches). The
`constant` removal above still holds: an `override` row is never distributed. Each group also names
its `seam`, the vendor it configures as a kebab-case id or null for DiveDay's own setting, so a
vendor is findable from its configuration; the registry refuses at import a group without one.

## Amendment, 2026-12-10: the compiler reads the registry

`ENV_GROUPS` is `const`-asserted, so its key names are a type. `src/lib/platform/env.ts` takes only
those: `readEnv(key)` for one value, `Environment` for a parameter that is the environment (defaulted
to `liveEnvironment()`), so a key with no row fails `tsc`. `NODE_ENV` and `NEXT_PUBLIC_*` are read in
`src/lib/platform/inlined-env.ts`, written literally because Next inlines only literal reads. Three
Biome plugins hold the rest: `processEnv` keeps `process.env` out of the rest of `src/`, `envType`
types every `env` as `Environment`, and `harnessSwitch` keeps `DIVEDAY_E2E` and `DIVEDAY_CLOCK`
inside `runtimeMode()`. They replaced the `env-reads` and `harness-env` guards.

## Amendment, 2026-12-25: a blank `APP_HOST` is no override

The app always knows its own address. `.env.example` prints `APP_HOST=`, so a pasted copy used to
switch off every link the app sends, the roll-call alert included, with every check green. A blank or
whitespace `APP_HOST` now means the compiled origin, as an absent one does, and `publicAppUrl()` is
never null. A malformed one still fails the boot. Set and empty still means off for the SES sender,
the Connect client id, the Sentry DSN and the inbound mail domain, which are optional features.

## Alternatives considered

- **Add the minted credentials to `stackManaged` and keep the merge.** The one-line version of this
  fix, shipped in #460 as a pattern rule. It closes the specific hole but keeps the mechanism: the
  next value that is stack-written and not credential-shaped (a RUM monitor id, a log group name)
  falls through the same way. Kept as a belt only until this replaced it.
- **Make every non-empty stack value win, with no list at all.** Simpler, and wrong: it would force
  `APP_HOST` to `https://dive.day` on every workstation, since the stack writes it non-empty.
  Provenance, not emptiness, is the right discriminator.
- **A third file for legitimate local overrides.** Considered and dropped — there is nothing to put
  in it. The repo already degrades without local values: no `DATABASE_URL` means embedded PGlite, no
  `APP_HOST` means the dev server's own port. A file for developer preferences would have re-introduced
  precedence for the sake of an empty set.
