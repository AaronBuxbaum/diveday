import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/records/waiver-tidy.ts";
const IMPORTS = `import { waiverRecords } from "@/db/schema";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "waiverWrite");

describe("waiverWrite", () => {
  it.each([
    ["a record inserted", "export const f = (tx, row) => tx.insert(waiverRecords).values(row);"],
    [
      "a record superseded by hand",
      "export const f = (tx, now) => tx.update(waiverRecords).set({ supersededAt: now });",
    ],
    ["a record deleted", "export const f = (tx) => tx.delete(waiverRecords);"],
  ])("refuses %s outside the table module", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it.each([
    [
      "a renamed import",
      `import { waiverRecords as releases } from "@/db/schema";\nexport const f = (tx) => tx.delete(releases);`,
      `${FILE}:2`,
    ],
    [
      "an alias of the table",
      "const releases = waiverRecords;\nexport const f = (tx) => tx.delete(releases);",
      `${FILE}:2`,
    ],
    [
      "the table handed to a helper that writes it",
      "const erase = (tx, table) => tx.delete(table);\nexport const f = (tx) => erase(tx, waiverRecords);",
      `${FILE}:3`,
    ],
    [
      "the table carried in an object",
      "export const f = (tx, write) => write(tx, { table: waiverRecords });",
      `${FILE}:2`,
    ],
    [
      "a write through the schema namespace",
      `import * as schema from "@/db/schema";\nexport const f = (tx) => tx.delete(schema.waiverRecords);`,
      `${FILE}:3`,
    ],
  ])("refuses %s", (_name, body, line) => {
    expect(lint(body)).toEqual([line]);
  });

  it("names the table module in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const f = (tx) => tx.delete(waiverRecords);\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "waiverWrite");
    expect(refusal?.message).toMatch(/@\/db\/waivers\/waiver-records/);
  });

  it("refuses a write in a test fixture that is not the one exempt file", () => {
    const file = "src/test/shop-facts/boat-states.ts";
    expect(lint("export const f = (tx) => tx.delete(waiverRecords);", file)).toEqual([`${file}:2`]);
  });

  it.each([
    "export const f = (db) => db.select().from(waiverRecords);",
    "export const f = (db, q) => db.select().from(q).innerJoin(waiverRecords, q.on);",
    "export const columns = getTableColumns(waiverRecords);",
    "export const f = (db) => db.select({ id: waiverRecords.id }).from(waiverRecords);",
    "export const f = (db) => db.select({ record: waiverRecords }).from(waiverRecords);",
    'export const f = (q) => q.for("update", { of: waiverRecords });',
  ])("leaves a read alone: %s", (body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/db/waivers/waiver-records.ts",
    "src/db/seed/medical-review.ts",
    "src/db/waivers/waivers.test.ts",
    "src/test/shop-facts/mark-mixed-waiver-delivery.ts",
  ])("leaves %s alone", (file) => {
    expect(
      lint("export const f = (tx, row) => tx.insert(waiverRecords).values(row);", file),
    ).toEqual([]);
  });
});
