# copy-types

`scripts/check-copy-types.mjs` counts the words each file under `src/app`, `src/components` and `src/features` declares by hand: every string field, and every function that returns a string, in a type named `…Copy`, `…Words`, `…Labels` or `…Strings`, or in an inline `copy: { … }`, `words: { … }` or `labels: { … }` prop. Tests and fixtures are not held. A file above its number in the `copy-types` section of `scripts/ratchets.json`, or a file with none banked that gains one, is refused. A fall is not refused: bank it with `node scripts/check-copy-types.mjs --write`.

A copy type is the message bundle retyped: once in the type, once where a server file fills it, and once where each layer passes it on. ADR 20260811-staff-copy-provider replaced that with a provider.

## Converting an area

1. Render every state of the area in both locales through its real server assembly, and keep the HTML.
2. In each client component, `const t = useStaffTranslations()`, and `copy.save` becomes `t("area.section.save")`: the full key, as the server writes it. A `…One`/`…Other` pair that `pluralForm()` chose between becomes one ICU plural. `t.raw()` is still how a shared component that fills its own template gets one.
3. Mount `StaffIntlProvider` in the page body around the client component, listing the smallest paths that cover it: a section, or a single message. `pnpm check:intl-providers` names any key the list misses.
4. Delete the type, the file that built it and any key nothing reads (`pnpm check:bundle-reach`).
5. In tests, `renderStaff()` (`src/test/staff-intl.tsx`) replaces a fixture of made-up words.
6. Render again, compare the HTML byte for byte, then bank the fall.

A route with a budget in `scripts/perf-budget.mjs` must pass `pnpm build && pnpm perf:budget` before its conversion is kept: the first `useStaffTranslations()` on a route ships the translator to it.
