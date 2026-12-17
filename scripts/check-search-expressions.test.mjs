import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXPRESSIONS, expressionProblems, QUERY, SCHEMA } from "./check-search-expressions.mjs";

const query = [
  "export function phoneArm(person, digits) {",
  "  return sql`regexp_replace(coalesce(${person.phone}, ''), '[^0-9]', '', 'g') like ${digits}`;",
  "}",
  "export function nameArm(person, like) {",
  "  return sql`immutable_unaccent(${person.fullName}) ilike immutable_unaccent(${like})`;",
  "}",
].join("\n");
const schema = [
  "index('people_full_name_trgm_idx').using('gin',",
  "  sql`immutable_unaccent(${table.fullName}) gin_trgm_ops`),",
  "index('people_phone_digits_trgm_idx').using('gin',",
  "  sql`regexp_replace(coalesce(${table.phone}, ''), '[^0-9]', '', 'g') gin_trgm_ops`),",
].join("\n");

describe("expressionProblems", () => {
  it("leaves a query and an index that write the same expressions alone", () => {
    expect(expressionProblems(query, schema)).toEqual([]);
  });

  it("refuses the index that lost the backslash's meaning, naming the file and line", () => {
    const [problem, ...rest] = expressionProblems(query, schema.replace("'[^0-9]'", "'D'"));
    expect(rest).toEqual([]);
    expect(problem).toMatch(new RegExp(`^${SCHEMA}:4: the phone digits index no longer reads`));
    expect(problem).toContain("sequential scan");
  });

  it("refuses a query arm without coalesce, and a name arm on the bare column", () => {
    const found = expressionProblems(
      query
        .replace("coalesce(${person.phone}, '')", "${person.phone}")
        .replace("immutable_unaccent(${person.fullName}) ilike", "${person.fullName} ilike"),
      schema,
    );
    expect(found).toEqual([
      expect.stringMatching(new RegExp(`^${QUERY}:5: the accent-blind name arm`)),
      expect.stringMatching(new RegExp(`^${QUERY}:2: the phone digits arm`)),
    ]);
  });

  it("refuses an index built on another column", () => {
    expect(expressionProblems(query, schema.replace("table.fullName", "table.email"))).toEqual([
      expect.stringContaining(`${SCHEMA}:2: the accent-blind name index`),
    ]);
  });

  it("holds the two expressions the real query and schema carry", () => {
    expect(EXPRESSIONS.map((expression) => expression.name)).toEqual([
      "accent-blind name",
      "phone digits",
    ]);
    expect(expressionProblems(readFileSync(QUERY, "utf8"), readFileSync(SCHEMA, "utf8"))).toEqual(
      [],
    );
  });
});
