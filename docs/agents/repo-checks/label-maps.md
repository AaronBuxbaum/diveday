# label-maps

`scripts/check-label-maps.mjs` holds the label-maps table to the maps it proves. `src/i18n/label-maps.test.ts` renders every code of every closed message-key map in every locale, so a code mapped to a missing key, a key that reads as English in Spanish, or a compound code that renders as itself fails there. A table proves only the maps in it, so the guard makes sure it holds all of them.

It finds each map as `const NAME: Record<…>` whose type arguments name a message key, in every non-test module directly under `src/i18n` and in every `src/features/<area>/<concept>/labels.ts` (`scripts/label-map-source.mjs`, comments stripped). It finds each row as the literal pair `module: "…", map: "…"` in `src/i18n/label-maps.test.ts` and `src/i18n/label-maps-*-test-fixtures.ts`.

It refuses a map with no row, a row naming no map (a renamed or deleted one), a second row for one map, a table file whose `module:` keys are not all such literal pairs (a row it cannot read), and a scan that finds no map or no row. There is no allowlist.

The fix for a new map is a row in the table that renders every code; for a deleted map, delete its row.
