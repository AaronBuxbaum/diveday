# 20260811-staff-copy-provider — A staff provider replaces hand-typed word props

- **Status:** Accepted
- **Date:** 2026-11-03
- **Supersedes:** the "no `StaffIntlProvider`" decision in [20260730-staff-copy-localization](20260730-staff-copy-localization.md) (point 1 only; the ratchet, the codes-not-sentences rule and the proof surfaces stand)

## Context

That ADR kept staff copy server-side for two reasons: `useTranslations()` types against one global `AppConfig.Messages` (the diver bundle), and staff copy has no business in an anonymous visitor's JavaScript. The cost was a prop-drilling pattern: 173 staff `.tsx` files reference `StaffTranslator`, and a client component such as the calendar panel took a 24-field hand-typed `Copy` object that the page filled one `t()` call at a time (issue #2771).

## Decision

Both reasons are met by mechanism instead of prohibition.

1. **`StaffIntlProvider`** (`src/i18n/StaffIntlProvider.tsx`) carries only the parts of the staff bundle it is given, explicit config like `DiverIntlProvider`. A part is a file (`calendar`), a section (`schedule.builder`) or a single message (`words.busy.adding`), so a page takes its few keys from a large file without shipping the rest.
2. **`useStaffTranslations()`** (`src/i18n/use-staff-translations.ts`) is `staffTranslator` on the client: the same type and the same full keys, so a key is searched for in one spelling and a helper that takes a `StaffTranslator` serves both sides. A missing key is a type error. It is the only place the cast from next-intl's diver-typed hook lives, which leaves `AppConfig.Messages` untouched.
3. **Three guards.** `pnpm check:repo architecture` refuses both names outside `src/app/shop/**` and `src/app/offline-manifest/**`, so an anonymous page cannot mount staff copy. `pnpm check:repo intl-providers` refuses a client component whose keys the provider above it does not carry. `pnpm check:repo copy-types` banks each file's hand-typed words, and the count only falls.

Server Components keep `staffTranslator`. Client components convert an area at a time, and the hand-typed copy types and `copy={{ }}` assemblies go with each ([recipe](../../agents/repo-checks/copy-types.md#converting-an-area)).

## Alternatives considered

- **Keep the props.** Safe, and what ships today, but every staff client component pays 24 hand-typed fields and a page that assembles them, and the pattern never shrinks.
- **Widen `AppConfig.Messages` to include staff keys.** Every diver `t()` call would then accept keys its provider cannot resolve; refused in the original ADR and still refused.
- **One provider with a `staff` section and a runtime check.** A runtime miss renders a key; the import-level guard fails the build instead.

## Consequences

- The staff copy a provider names ships to the client of the page that mounts it. That page is behind a staff session, as `/offline-manifest` already is.
- A key missing from `namespaces` renders as its key, the same silent failure the diver provider has; the guard refuses it before it ships.
- A route's first provider brought next-intl's client runtime with it, about 13 KB compressed; since [20261224](20261224-staff-words-parsed-on-the-server.md) it brings under 1 KB.
- Nothing is lost on conversion: the bundles, keys and Spanish are unchanged.
