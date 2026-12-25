import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/trips/lenses.ts";
const query = (order) => `export const q = (db, t) =>\n  db.select().from(t)\n    ${order};\n`;
const refused = (order, file = FILE) => refusals({ [file]: query(order) }, "timeIdOrder");

describe("timeIdOrder", () => {
  it.each([
    ["a timestamp and then an id", ".orderBy(asc(t.createdAt), asc(t.id))"],
    [
      "the descending twin, after other keys",
      ".orderBy(desc(t.occurredOn), desc(t.importedAt), desc(t.id))",
    ],
    ["an id of a joined table", ".orderBy(asc(trips.startsAt), asc(bookings.id))"],
    ["a raw SQL timestamp", ".orderBy(sql`${t.lastRolledAt} asc nulls first`, asc(t.id))"],
    ["bare columns", ".orderBy(t.name, t.startsAt, t.id)"],
    [
      "the pair after seven other keys",
      ".orderBy(t.a, t.b, t.c, t.d, t.e, t.f, t.g, t.startsAt, t.id)",
    ],
  ])("refuses %s", (_name, order) => {
    expect(refused(order)).toEqual([`${FILE}:3`]);
  });

  it.each([
    ["a predictable key between the two", ".orderBy(asc(t.startsAt), asc(t.title), asc(t.id))"],
    ["a timestamp alone", ".orderBy(desc(t.createdAt))"],
    ["an id alone", ".orderBy(asc(t.id))"],
    ["an id after a key that is not a timestamp", ".orderBy(asc(t.fullName), asc(t.id))"],
    ["a column that only contains At", ".orderBy(asc(t.Attempts), asc(t.id))"],
    ["an id that is not the last key", ".orderBy(asc(t.startsAt), asc(t.id), asc(t.position))"],
  ])("leaves %s alone", (_name, order) => {
    expect(refused(order)).toEqual([]);
  });

  it("leaves an order spelled through unshownOrder, a test and the export alone", () => {
    expect(refused(".orderBy(...unshownOrder(asc(t.createdAt), asc(t.id)))")).toEqual([]);
    expect(
      refused(
        ".orderBy(\n      ...unshownOrder(\n        sql`${t.checkedAt} asc nulls first`,\n        t.id,\n      ),\n    )",
      ),
    ).toEqual([]);
    expect(refused(".orderBy(asc(t.createdAt), asc(t.id))", "src/db/trips/lenses.test.ts")).toEqual(
      [],
    );
    expect(
      refused(".orderBy(asc(t.createdAt), asc(t.id))", "src/db/export/shop-context.ts"),
    ).toEqual([]);
  });

  it.each([
    ["an order that ends on a name", ".orderBy(...unshownOrder(asc(t.createdAt), asc(t.name)))"],
    [
      "an id after a key that is not a timestamp",
      ".orderBy(...unshownOrder(asc(t.title), asc(t.id)))",
    ],
    ["a timestamp alone", ".orderBy(...unshownOrder(desc(t.createdAt)))"],
  ])("refuses unshownOrder around %s, which needs no exemption", (_name, order) => {
    expect(refused(order)).toEqual([`${FILE}:3`]);
  });

  it("reads a function declaration's body as well as an arrow's", () => {
    const source = (order) =>
      `export async function q(db, t) {\n  return db\n    .select()\n    .from(t)\n    ${order};\n}\n`;
    expect(
      refusals({ [FILE]: source(".orderBy(asc(t.createdAt), asc(t.id))") }, "timeIdOrder"),
    ).toEqual([`${FILE}:5`]);
    expect(
      refusals(
        { [FILE]: source(".orderBy(...unshownOrder(asc(t.createdAt), asc(t.id)))") },
        "timeIdOrder",
      ),
    ).toEqual([]);
  });

  it("holds in every layer that orders rows", () => {
    for (const file of [
      "src/features/gear/x.ts",
      "src/app/shop/[shopSlug]/x/page-body.tsx",
      "src/lib/x.ts",
    ]) {
      expect(refused(".orderBy(asc(t.createdAt), asc(t.id))", file)).toEqual([`${file}:3`]);
    }
  });
});
