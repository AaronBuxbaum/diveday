import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/boarding/trail.ts";
const query = (order) => `export const q = (db, t) =>\n  db.select().from(t)\n    ${order};\n`;
const refused = (order, file = FILE) => refusals({ [file]: query(order) }, "timeLastOrder");

describe("timeLastOrder", () => {
  it.each([
    ["a timestamp alone", ".orderBy(asc(t.occurredAt))"],
    ["a bare timestamp column", ".orderBy(t.createdAt)"],
    ["two timestamps", ".orderBy(asc(t.occurredAt), asc(t.createdAt))"],
    ["a timestamp after a sort key", ".orderBy(asc(t.sortOrder), asc(t.createdAt))"],
    ["the descending twin", ".orderBy(desc(t.servicedOn), desc(t.createdAt))"],
    ["a raw SQL timestamp", ".orderBy(sql`${t.lastRolledAt} asc nulls first`)"],
    [
      "a timestamp after seven other keys",
      ".orderBy(t.a, t.b, t.c, t.d, t.e, t.f, t.g, t.startsAt)",
    ],
  ])("refuses %s", (_name, order) => {
    expect(refused(order)).toEqual([`${FILE}:3`]);
  });

  it.each([
    ["a sequence after the time", ".orderBy(asc(t.occurredAt), asc(t.seq))"],
    ["a name and the id after the time", ".orderBy(asc(t.startsAt), asc(t.title), asc(t.id))"],
    ["an id alone", ".orderBy(asc(t.id))"],
    ["a column that only contains At", ".orderBy(asc(t.Attempts))"],
    ["a raw SQL key that ends on the id", ".orderBy(sql`coalesce(${t.endedAt}, ${t.id})`)"],
    ["a position", ".orderBy(asc(t.sortOrder))"],
  ])("leaves %s alone", (_name, order) => {
    expect(refused(order)).toEqual([]);
  });

  it("leaves an order that says why a tiebreak would be a lie, a test and the export alone", () => {
    expect(
      refused(
        ".orderBy(\n      // biome-ignore lint/plugin/timeLastOrder: one row per key, the time is unique\n      asc(t.createdAt),\n    )",
      ),
    ).toEqual([]);
    expect(refused(".orderBy(asc(t.createdAt))", "src/db/boarding/trail.test.ts")).toEqual([]);
    expect(refused(".orderBy(asc(t.createdAt))", "src/db/export/shop-context.ts")).toEqual([]);
  });

  it("holds in every layer that orders rows", () => {
    for (const file of [
      "src/features/gear/x.ts",
      "src/app/shop/[shopSlug]/x/page-body.tsx",
      "src/lib/x.ts",
    ]) {
      expect(refused(".orderBy(desc(t.createdAt))", file)).toEqual([`${file}:3`]);
    }
  });
});
