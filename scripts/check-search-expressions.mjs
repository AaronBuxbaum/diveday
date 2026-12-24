import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

// Each staff search arm that runs an expression rather than a bare column, in `src/db/people/person-search.ts`, writes the same expression as the trigram index under it in `src/db/schema/core.ts`, so Postgres matches the query to the index.
//
// @guard search-expressions
// @rule db

const GUARD = "search-expressions";
export const QUERY = "src/db/people/person-search.ts";
export const SCHEMA = "src/db/schema/core.ts";
export const EXPRESSIONS = [
  {
    name: "accent-blind name",
    anchor: "immutable_unaccent(",
    query: `immutable_unaccent(\${person.fullName}) ilike`,
    index: `immutable_unaccent(\${table.fullName}) gin_trgm_ops`,
  },
  {
    name: "phone digits",
    anchor: "regexp_replace(",
    query: `regexp_replace(coalesce(\${person.phone}, ''), '[^0-9]', '', 'g')`,
    index: `regexp_replace(coalesce(\${table.phone}, ''), '[^0-9]', '', 'g')`,
  },
];
const FIX =
  "Postgres uses an expression index only when the query's expression parses to the same tree, so a differing character class, coalesce or column turns every search into a sequential scan of people. Write the expression the same way in both files, `person.` in the query and `table.` in the index.";

function lineOf(source, text) {
  const index = source.indexOf(text);
  return index < 0 ? 1 : source.slice(0, index).split("\n").length;
}

export function expressionProblems(query, schema) {
  const problems = [];
  for (const expression of EXPRESSIONS) {
    if (!query.includes(expression.query))
      problems.push(
        `${QUERY}:${lineOf(query, expression.anchor)}: the ${expression.name} arm no longer reads \`${expression.query}\`. ${FIX}`,
      );
    if (!schema.includes(expression.index))
      problems.push(
        `${SCHEMA}:${lineOf(schema, expression.anchor)}: the ${expression.name} index no longer reads \`${expression.index}\`. ${FIX}`,
      );
  }
  return problems;
}

function main() {
  const read = (file) => readFileSync(path.join(process.cwd(), file), "utf8");
  const problems = expressionProblems(read(QUERY), read(SCHEMA));
  if (problems.length > 0) {
    console.error(`${GUARD}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `${GUARD}: the ${EXPRESSIONS.map((e) => e.name).join(" and ")} expressions match their indexes`,
  );
}

if (import.meta.main) main();
