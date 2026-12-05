# Switching pages: where to edit

Part of the **switching-pages** skill ([SKILL.md](SKILL.md)). Read it before the first edit to a switching guide, to find the file that owns each part of it.

## Where to edit

| Change | File |
| --- | --- |
| Guide content (steps, scope notes, `coexist` block, `sources`) | `src/lib/public-site/migration-guides.ts` — one `MigrationGuide` entry per incumbent |
| The shared guide composition (hero, move rail, scope/import phases, CTAs, sources) | `src/app/(marketing)/switching/_components/guide.tsx`, with the phases in `guide-phases.tsx`, the loading skeleton in `guide-skeleton.tsx` and the FareHarbor transfer choice in `guide-fareharbor.tsx` |
| Which phases a guide renders, and its own prose sections | `src/app/(marketing)/switching/[competitor]/page.tsx`, `src/app/(marketing)/switching/spreadsheet/page.tsx` |
| Words every guide shares (the rail, the scope table, the importer walkthrough, the CTAs) | `switching.common.*` in the diver bundles |
| Hub page (the guide index) | `src/app/(marketing)/switching/page.tsx` |
| Import scope table (never paraphrase it) | `IMPORT_HONESTY_TABLE` in `src/lib/records/import/fields.ts` |

A guide is a **live page only** — registering a `MigrationGuide` entry publishes it immediately,
there is no draft/planned state. Use sourced export instructions. When an owner requests an incumbent whose export path cannot
be verified, publish an explicitly qualified sample-review plan rather than a guessed menu.
See [the current review](../../../docs/product/switching-review-20261111.md).
