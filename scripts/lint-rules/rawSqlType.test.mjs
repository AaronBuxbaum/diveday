import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/new-reader.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "rawSqlType");

describe("rawSqlType", () => {
  it.each([
    ["a typed template", "export const a = sql<number>`count(*)`;"],
    ["one off a namespace", "export const a = drizzle.sql<number>`count(*)`;"],
    ["one that also has a decoder", "export const a = sql<Date>`min(x)`.mapWith(asInstant);"],
    ["a type given to its alias", 'export const a = sql`count(*)`.as<number>("n");'],
    ["a type given to no alias", "export const a = sql`count(*)`.as<number>();"],
    ["Number as the decoder", "export const a = sql`count(*)`.mapWith(Number);"],
    ["Boolean as the decoder", "export const a = sql`exists (select 1)`.mapWith(Boolean);"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it("refuses a type argument broken over lines", () => {
    expect(lint("export const a = sql<\n  number | null\n>`max(depth)`;")).toEqual([`${FILE}:1`]);
  });

  it.each(["src/db/a.test.ts", "src/test/db.ts", "src/db/platform/sql-values.ts"])(
    "exempts nothing: %s",
    (file) => {
      expect(lint("export const a = sql<number>`count(*)`;", file)).toEqual([`${file}:1`]);
    },
  );

  it("names the fix in its message", () => {
    const { diagnostics } = lintFixtures({ [FILE]: "export const a = sql<number>`count(*)`;\n" });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "rawSqlType");
    expect(refusal?.message).toMatch(/mapWith\(asInteger\)/);
  });

  it.each([
    ["a decoded template", "export const a = sql`count(*)`.mapWith(asInteger);"],
    ["a column as the decoder", "export const a = sql`min(x)`.mapWith(trips.startsAt);"],
    ["an untyped predicate", "export const a = sql`x is null`;"],
    ["a named alias", 'export const a = sql`count(*)`.mapWith(asInteger).as("n");'],
    ["another typed tag", "export const a = css<Props>`color: red`;"],
    ["the words in a comment", "// sql<number>`count(*)`\nexport const a = 1;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });
});
