# excuses

`scripts/check-excuses.mjs` diffs the branch against its merge base with the trunk and refuses a new excuse from a rule, whichever tool reads it: every `<tag>-ok` comment (`effect-ok`, `length-ok`, all of them), `biome-ignore`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `diveday:allow-*`, `i18n-exempt`, `eslint-disable`, `oxlint-disable`, `prettier-ignore` and the coverage tools' `ignore`. It reads `src`, `e2e`, `scripts`, `infra`, `workers`, `extension`, `native` and the workflows. Each kind is counted on its own (`biome-ignore` per lint rule), so removing one never pays for another: a file's count and the total across the diff may not rise; a split or a move carries its excuses along.

An exception listed in a settings file is the same excuse, so `scripts/settings-excuses.mjs` holds those lists too, and none may grow: a `"!path"` or a rule switched off in `biome.json` or the Oxlint config, a path in a `tsconfig` `exclude`, a workflow's `continue-on-error`, and any list named `ALLOW`, `EXEMPT`, `EXCEPT` or the like inside a script under `scripts/`. A lint rule or a check that is new in the change may say where it applies. Swapping one entry for another (a renamed file) passes. `DELIBERATELY_IDENTICAL` in `check-locale.mjs` is a list of facts about Spanish, not of exceptions, and may grow.

An excuse is for what cannot be done, not for what is hard (Aaron, 2026-12-24). So the way past red is to do what the rule asks:

- **A break no test catches**: test it, or write the line so the break is impossible; the drills read no comment, so nothing on a line excuses it. `a ?? b` where `a` is never empty becomes a type without the empty case; a guard for the type's sake becomes a value that cannot be missing.
- **A long function or file**: split it at a real seam.
- **An effect or a timer**: derive the value while rendering, act in the event handler, or call a hook in `src/components` or `src/lib`.
- **A lint rule or a type**: fix the type; use the name the rule reads (`unshownOrder`, `byPlace`, `placeholders`).

If it truly cannot be done, that is Aaron's decision: file a `ready-for-human` issue, record the answer in `docs/product/human-decisions/`, and name its `H-` id on the excuse's own line. The decision's text must name the excuse (`length-ok`, the lint rule), so an unrelated decision allows nothing. A settings file cannot carry the id, so there the decision's text names the file and the entry.

Two things are not excuses: `@ts-expect-error` in a test, which asserts that a type refuses the line below, and `no-shop-ok`, a fact about a function that the cross-shop sweep checks. A migration's `diveday:allow-destructive` line lives in SQL and is held by [migrations](migrations.md).
