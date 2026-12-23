import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/new-reader.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "unknownCast");

describe("unknownCast", () => {
  it.each([
    ["a cast through unknown", "export const a = (b) => b as unknown as AppDb;"],

    ["a parenthesized one", "export const a = (b) => (b as unknown) as AppDb;"],
    ["an angle-bracket one", "export const a = (b) => <AppDb>(<unknown>b);"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it("refuses one across a line break, where the cast begins", () => {
    expect(lint("export const a = (b) =>\n  b as\n    unknown as AppDb;")).toEqual([`${FILE}:2`]);
  });

  it("names the fix in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: "export const a = (b) => b as unknown as AppDb;\n",
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "unknownCast");
    expect(refusal?.message).toMatch(/zod parse/);
  });

  it.each([
    ["a plain cast", "export const a = (b) => b as AppDb;"],
    ["a cast to unknown alone", "export const a = (b) => b as unknown;"],
    ["the words in a comment", "// b as unknown as AppDb\nexport const a = 1;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/db/a.test.ts",
    "src/db/a.postgres.test.ts",
    "src/db/a.test-support.ts",
    "src/app/x/_components/roster-test-fixtures.tsx",
    "src/test/db.ts",
    "src/types/env.d.ts",
  ])("leaves %s alone", (file) => {
    expect(lint("export const a = (b) => b as unknown as AppDb;", file)).toEqual([]);
  });
});
