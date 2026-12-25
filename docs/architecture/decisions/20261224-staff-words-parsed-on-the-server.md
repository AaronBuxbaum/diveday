# 20261224-staff-words-parsed-on-the-server — Staff words reach the client already parsed

- **Status:** Accepted
- **Date:** 2026-12-24
- **Amends:** [20260811-staff-copy-provider](20260811-staff-copy-provider.md) (how the provider carries its words; its names, keys and guards stand)

## Context

`useStaffTranslations()` was next-intl's `useTranslations`, so the first staff client component to read a word on a route brought next-intl's client runtime and its ICU message parser: 12.4 KB gzip. Converting hand-typed copy on Today and the boat manifest put both over the budgets in `scripts/perf-budget.mjs`. Every staff route still to convert would pay the same, and the two ways round it were a higher budget or loading a component late, which put a wildlife tally between a crew and the after-dive roll call when its chunk was lost.

## Decision

`StaffIntlProvider` parses the messages it picks on the server, once per message per process, with `@eloqnt/icu-minify/compile`. The client gets the parsed words and `@eloqnt/icu-minify/format`, under 1 KB, behind the same `useStaffTranslations()` and the same `StaffTranslator` type.

`@eloqnt/icu-minify` is next-intl's own compiler, already installed as its dependency; it becomes a direct one.

`t()`, `t.has()` and `t.raw()` (of a plain `{name}` template) work on the client. `t.rich()` and `t.markup()` throw: a sentence with markup is worded in a Server Component.

## Alternatives considered

- **next-intl's `messages.precompile`.** It needs next-intl's build plugin and its message loader, which this app does not use, and it drops `t.raw()` from both bundles.
- **Raise the budgets.** Each phone would download the parser on every staff route, for messages the server has already read.
- **Load the converted components late.** A lost chunk takes the page's error screen with it.

## Consequences

- `src/i18n/staff-words.test.ts` compares every message in both locales with next-intl's own wording, so a compiler upgrade that differs fails.
- A plural or number argument must be a number on the client, where next-intl coerced a string.
- Diver pages keep next-intl's provider; the same change is open to them later.
