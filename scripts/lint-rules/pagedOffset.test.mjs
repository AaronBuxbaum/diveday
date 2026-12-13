import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/trips/x.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "pagedOffset");

describe("pagedOffset", () => {
  it.each([
    [
      "a hand-computed page",
      "export const q = (db, t, page) => db.select().from(t).limit(20).offset((page - 1) * 20);",
    ],
    [
      "an offset from the caller",
      "export const q = (db, t, o) => db.select().from(t).limit(o.limit).offset(o.offset ?? 0);",
    ],
    [
      "an offset in a helper offsetPage calls",
      "const rows = (db, t, offset) => db.select().from(t).offset(offset);\nexport const p = (db, t) => offsetPage({ page: 1, pageSize: 20, countRows: async () => 0, fetchRows: (offset) => rows(db, t, offset) });",
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("names offsetPage in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: "export const q = (db, t) => db.select().from(t).offset(20);\n",
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "pagedOffset");
    expect(refusal?.message).toMatch(/offsetPage\(\{ page, pageSize, countRows, fetchRows \}\)/);
  });

  it.each([
    [
      "an offset inside fetchRows",
      "export const p = (db, t) => offsetPage({ page: 1, pageSize: 20, countRows: async () => 0, fetchRows: async (offset, limit) => db.select().from(t).limit(limit).offset(offset) });",
    ],
    [
      "a dynamic query paged inside fetchRows",
      "const rows = (db, t) => db.select().from(t).$dynamic();\nexport const p = (db, t) => offsetPage({ page: 1, pageSize: 20, countRows: async () => 0, fetchRows: (offset, limit) => rows(db, t).limit(limit).offset(offset) });",
    ],
    [
      "an offset inside a typed offsetPage",
      "export const p = (db, t) => offsetPage<Row>({ page: 1, pageSize: 20, countRows: async () => 0, fetchRows: (offset, limit) => db.select().from(t).offset(offset).limit(limit) });",
    ],
    ["a limit alone", "export const q = (db, t) => db.select().from(t).limit(6);"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("holds production src and leaves tests alone", () => {
    const body = "export const q = (db, t) => db.select().from(t).offset(20);";
    expect(lint(body, "src/features/x/store.ts").length).toBe(1);
    expect(lint(body, "src/db/trips/x.test.ts")).toEqual([]);
  });
});
