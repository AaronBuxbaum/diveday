# copy-types

`scripts/check-copy-types.mjs` counts the words each file under `src/app`, `src/components` and `src/features` declares by hand: every string field, and every function that returns a string, in a type named `…Copy`, `…Words`, `…Labels` or `…Strings`, or in an inline `copy: { … }`, `words: { … }` or `labels: { … }` prop. Tests and fixtures are not held. Each such line is refused unless `// copy-type-ok: <why>` sits above it; a tag with no reason or with no hand-typed word below it is refused too.

A copy type is the message bundle retyped: once in the type, once where a server file fills it, and once where each layer passes it on. ADR 20260811-staff-copy-provider replaced that with a provider.

## Converting an area

1. Render every state of the area in both locales through its real server assembly, and keep the HTML.
2. In each client component, `const t = useStaffTranslations()`, and `copy.save` becomes `t("area.section.save")`: the full key, as the server writes it. A `…One`/`…Other` pair that `pluralForm()` chose between becomes one ICU plural. `t.raw()` is still how a shared component that fills its own template gets one.
3. Mount `StaffIntlProvider` in the page body around the client component, listing the smallest paths that cover it: a section, or a single message. `pnpm check:repo intl-providers` names any key the list misses.
4. Delete the type, the file that built it and any key nothing reads (`pnpm check:repo bundle-reach`).
5. In tests, `renderStaff()` (`src/test/staff-intl.tsx`) replaces a fixture of made-up words.
6. Render again, compare the HTML byte for byte, then bank the fall.

A route with a budget in `scripts/perf-budget.mjs` must pass `pnpm build && pnpm perf:budget` before its conversion is kept. The words arrive parsed (ADR 20261224-staff-words-parsed-on-the-server), so `useStaffTranslations()` itself costs under 1 KB.
