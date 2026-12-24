import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/people/people.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "uniqueViolation");

describe("uniqueViolation", () => {
  it("refuses a hand-spelled unique-violation check", () => {
    expect(lint('export const f = (error) => error.code === "23505";')).toEqual([`${FILE}:1`]);
  });

  it("leaves the helper, the tests and another SQLSTATE alone", () => {
    const body = 'export const f = (error) => error.code === "23505";';
    expect(lint(body, "src/db/platform/query-helpers.ts")).toEqual([]);
    expect(lint(body, "src/db/people/people.test.ts")).toEqual([]);
    expect(lint('export const f = (error) => error.code === "23P01";')).toEqual([]);
  });
});
