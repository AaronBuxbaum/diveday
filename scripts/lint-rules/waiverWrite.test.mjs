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

  it("names the table module in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const f = (tx) => tx.delete(waiverRecords);\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "waiverWrite");
    expect(refusal?.message).toMatch(/@\/db\/waivers\/waiver-records/);
  });

  it("leaves a read alone", () => {
    expect(lint("export const f = (db) => db.select().from(waiverRecords);")).toEqual([]);
  });

  it.each([
    "src/db/waivers/waiver-records.ts",
    "src/db/seed/medical-review.ts",
    "src/db/waivers/waivers.test.ts",
    "src/test/shop-facts/boat-states.ts",
  ])("leaves %s alone", (file) => {
    expect(
      lint("export const f = (tx, row) => tx.insert(waiverRecords).values(row);", file),
    ).toEqual([]);
  });
});
