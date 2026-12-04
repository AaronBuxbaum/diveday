# The i18n rules

For `src/i18n/`; the rules themselves are in `.claude/rules/i18n.md`.

- **Bundles**: diver messages in `locales/<locale>/diver.json` (`diverTranslator`,
  `DiverIntlProvider` + `useTranslations()` for Client Components); DiveDay's own content (the
  marketing site, the switching guides) in `locales/<locale>/content/<section>.json`, composed into
  the diver bundle under the same `marketing.*`/`switching.*` keys by `messages.ts`, so
  `diver.json` stays the diver's chrome (issue #2773); staff messages in
  `locales/<locale>/staff/<namespace>.json` — one file per area, composed by `staff-messages.ts`
  (ADR 20260807-per-area-staff-bundles). A new area is a new file plus one import there, so parallel
  branches stop colliding in one 3,500-line bundle. `staffTranslator` is **server-side only** —
  staff Client Components take words as props.
- **Every key lands in every locale in the same change.** There is no "translate it later": a key
  missing from one locale fails `pnpm check:locale`, which also refuses a literal locale in the
  app. Deleting a key means all three edits at once: the call site, `en-US`, and `es-ES`.
- **Spanish**: read `src/i18n/locales/es-ES/README.md` first — terminology ("centro" for the shop
  entity, the retail-vs-entity split) and LatAm register are already decided.
- **Locale resolution** happens in one order: the reader's own choice (the
  `diveday_locale` cookie, `src/i18n/locale-cookie.ts`) → `Accept-Language` →
  `shops.default_locale`. The switcher is three doors onto one Server Action
  (`src/app/actions/set-locale.ts`), each language named in itself via `localeEndonym`, never from
  a bundle. Still **no `[locale]` route**: a locale in the path would fork every public URL and every
  canonical link (ADR 20260812-reader-chosen-language).
- **Provider coverage**: any diver Client Component that reads copy needs `DiverIntlProvider` above
  it, with a `namespaces` list that is not short; `scripts/check-intl-providers.mjs` fails
  otherwise, because the failure mode is a blank client-only 200.
- **Voice**: no message bundle reads as machine-written — a prose em-dash, an intensifier
  (*actually*, *genuinely*, *simply*), a "Here's how" lead-in, a "not just X" contrast or a "No X.
  No Y." run fails `pnpm check:voice`, per locale. So does a British spelling in English
  (*colour*, *centre*, *cancelled*, *grey*): DiveDay spells American (H-20261006-english-we-spell). The reasoning and the before/after table are in
  [docs/design/brand.md](../../design/brand.md)'s "What gives us away".
- **The apostrophe is `’` (U+2019)**, in every locale and in a route's `metadata` literals. A
  straight `'` fails `pnpm check:voice` unless it is ICU quoting — `'{depth18}'`, `'{{1}}'` — where
  the straight character is what makes the span a literal and a curly one would print. Both spellings
  render identically and no reader notices; Playwright matches them as different strings and every
  e2e spec hard-codes its English, which is what made this worth a guard (issue #1367).
- **Vocabulary the guards refuse**: Archive/Unarchive/Deactivate/soft-delete in any key or value
  (the `softDelete` Biome rule, ADR 20260820-every-delete-is-soft; each locale states its own
  word list); a word `config/vocabulary.mjs` refuses (`scripts/check-vocabulary.mjs`, the settled-words table that opens the glossary);
  ICU plurals that do not cover every category (`scripts/check-icu-plurals.mjs`).
- **Words that are DiveDay's, not a shop's**: the marine-life field guide (`marineLife.*` in
  `diver.json`, resolved by `marine-life-labels.ts`), readiness words (`readiness-labels.ts`),
  dive-site difficulty (`dive-site-labels.ts`), buddy-team words (`buddy-labels.ts`), gear words
  (`gear-labels.ts`). Never spell any of these inline in a surface.
- **Every sentence earns its place.** A caption restating its heading, an explanation of which rule
  won, an apology for a refusal — deleted, not shortened (the **copy-restraint** skill).
- Waiver and medical wording stays English pending H-20260730-jurisdiction-waiver-text-medical/H-20260724-current-typed-name-explicit — its date formatting is still
  locale-negotiated.
