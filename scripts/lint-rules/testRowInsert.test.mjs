import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/api/thing/route.test.ts";
const lint = (body, file = FILE) =>
  refusals({ [file]: `import { bookings } from "@/db/schema";\n${body}\n` }, "testRowInsert");
const INSERT = "export const f = (db) => db.insert(bookings).values({});";

describe("testRowInsert", () => {
  it.each([
    "shops",
    "peopleWithRemoved",
    "personRoles",
    "userAccounts",
    "tripsWithDeleted",
    "tripAssignments",
    "bookings",
    "cards",
    "courses",
    "diveSites",
    "interests",
    "waiverRecords",
  ])("refuses a test that inserts into %s by hand", (table) => {
    expect(lint(`export const f = (db) => db.insert(${table}).values({});`)).toEqual([`${FILE}:2`]);
  });

  it("leaves a table with no builder alone", () => {
    expect(lint("export const f = (db) => db.insert(boats).values({});")).toEqual([]);
  });

  it.each(["src/app/shop/a.test.ts", "src/app/s/a.test.tsx"])("holds %s", (file) => {
    expect(lint(INSERT, file)).toEqual([`${file}:2`]);
  });

  it("holds the finished areas", () => {
    const file = "src/features/waivers/store.test.ts";
    expect(lint(INSERT, file)).toEqual([`${file}:2`]);
  });

  it("holds a src/db folder nobody listed", () => {
    const file = "src/db/new-area/store.test.ts";
    expect(lint(INSERT, file)).toEqual([`${file}:2`]);
  });

  it.each(["src/test/rows.ts", "src/db/schema/bookings.test.ts", "src/db/money/a.test.ts"])(
    "leaves %s alone",
    (file) => {
      expect(lint(INSERT, file)).toEqual([]);
    },
  );
});
