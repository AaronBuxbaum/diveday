# search-expressions

`scripts/check-search-expressions.mjs` holds the two staff search arms that run an expression rather than a bare column: the accent-blind name (`immutable_unaccent(...)`, so "Jose" finds José) and the phone digits (`regexp_replace(coalesce(...), '[^0-9]', '', 'g')`). Each lives in `src/db/people/person-search.ts`, the one predicate every staff search box runs, and each has a trigram index in `src/db/schema/core.ts`.

Postgres matches a query to an expression index by comparing parsed trees. Whitespace is harmless, but a different character class, a missing `coalesce` or another column leaves the index unmatched and turns every search into a sequential scan of `people`. Comparing the source text of the two files is stricter than Postgres, and cheap. The query writes `person.`, the index `table.`; nothing else may differ.

What Postgres actually stored (GIN, the expression, the `'[^0-9]'` class that drizzle-kit once wrote as `'D'`) is read from a live database in `src/db/platform/search-indexes.test.ts`, which also checks that every `ilike(<table>.<column>, …)` arm under `src/db` and `src/features` has a trigram index. That sweep stays a test: it resolves columns through the Drizzle schema module and reads the indexes the committed migrations build, both of which the test runner provides and a guard script does not.
