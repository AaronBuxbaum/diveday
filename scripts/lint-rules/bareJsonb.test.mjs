import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/schema/gear.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "bareJsonb");

describe("bareJsonb", () => {
  it.each([
    ["a bare column", 'export const t = { tags: jsonb("tags") };'],
    ["one given a type", 'export const t = { tags: jsonb("tags").$type<string[]>().notNull() };'],
    ["one named by its key", "export const t = { tags: jsonb() };"],
    ["one off a namespace", 'export const t = { tags: pg.jsonb("tags") };'],
    ["one off the table callback", 'export const t = pgTable("t", (c) => ({ a: c.jsonb("a") }));'],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it("refuses a renamed import, whatever the column is then called", () => {
    expect(
      lint(
        'import { jsonb as loose } from "drizzle-orm/pg-core";\nexport const t = { a: loose("a") };',
      ),
    ).toEqual([`${FILE}:1`]);
  });

  it.each([
    ["a shaped column", 'export const t = { tags: jsonOf("tags", textList) };'],
    ["jsonb in SQL", "export const t = sql`'[]'::jsonb`;"],
    ["the word in a comment", '// jsonb("tags")\nexport const t = 1;'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("holds only the schema", () => {
    expect(lint('export const t = { a: jsonb("a") };', "src/db/gear/gear.ts")).toEqual([]);
  });
});
