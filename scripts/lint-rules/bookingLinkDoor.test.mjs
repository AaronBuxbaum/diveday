import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const DOOR = "src/db/bookings/booking-capabilities.ts";
const PRUNE = "src/features/records/retention/store.ts";
const FILE = "src/db/elsewhere.ts";
const lint = (body, file = FILE) =>
  refusals({ [file]: `export const f = () => {\n${body}\n};\n` }, "bookingLinkDoor");
const real = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

describe("bookingLinkDoor", () => {
  it.each([
    ["eq(bookingCapabilities.id, rowId)"],
    ["eq(rowId, bookingCapabilities.id)"],
    ["inArray(schema.bookingCapabilities.id, ids)"],
    ["and(isNull(x), ne(y, bookingCapabilities.id))"],
    ["sql`${bookingCapabilities.id} = ${rowId}`"],
    ["({ id: bookingCapabilities.id ?? rowId })"],
    ['bookingCapabilities["id"]'],
    ["schema.bookingCapabilities[column]"],
    ["const links = alias(bookingCapabilities, 'l');"],
    ["const table = bookingCapabilities;"],
    ["const table = schema.bookingCapabilities;"],
    ["({ from: bookingCapabilities, id: 1 })"],
    ["const pick = (t = bookingCapabilities) => t;"],
    ["const { id } = bookingCapabilities;"],
    ["getTableColumns(bookingCapabilities)"],
    ["sql`select 1 from booking_capabilities where id = ${rowId}`"],
    ["db.execute(sql.raw('delete from booking_capabilities where id = ' + id))"],
    ["const booking_capabilities = 1;"],
    ["q.where(eq(bookingCapabilities.id, rowId)).orderBy(bookingCapabilities.id)"],
    ["q.where(eq(bookingCapabilities.id, rowId)).orderBy(bookingCapabilities.id).limit(1)"],
    ["q.orderBy(bookingCapabilities.id, eq(bookingCapabilities.id, rowId))"],
    ["q.where(byId(bookingCapabilities.id))"],
    ["eq(bookingCapabilities./*c*/id, rowId)"],
    ["eq(bookingCapabilities/*c*/.id, rowId)"],
    ["eq(schema./*c*/bookingCapabilities.id, rowId)"],
    ["q.where(eq(db./*c*/bookingCapabilities.id, r)).orderBy(bookingCapabilities.id)"],
    ["alias(/*c*/ bookingCapabilities, 'l')"],
    ["getTableColumns(/*c*/ bookingCapabilities)"],
    ["const { id } = /*c*/ bookingCapabilities;"],
    ["const t = /*c*/ bookingCapabilities;"],
    ["q.where(eq(db.bookingCapabilities.id, rowId)).orderBy(bookingCapabilities.id)"],
    ["q.where(eq(t.schema.bookingCapabilities.id, rowId)).orderBy(schema.bookingCapabilities.id)"],
    ["q.where(eq(rowId, cond ? rowId : bookingCapabilities.id)).orderBy(bookingCapabilities.id)"],
    ["q.where(and({ id: cond ? rowId : bookingCapabilities.id })).orderBy(bookingCapabilities.id)"],
    ["q.where(eq(cond ? rowId : bookingCapabilities.id, rowId)).orderBy(bookingCapabilities.id)"],
    [
      "tx.select({ id: bookingCapabilities.id }).from(bookingCapabilities).where(eq(cond ? rowId : bookingCapabilities.id, rowId)).orderBy(bookingCapabilities.id)",
    ],
    ["q.where(byId(bookingCapabilities.id)).orderBy(bookingCapabilities.id)"],
    ["q.where(eq(identity(bookingCapabilities.id), rowId))"],
    ["q.where(isNull(schema.bookingCapabilities.id)).orderBy(schema.bookingCapabilities.id)"],
    ["q.where(sql`${sql.raw(String(bookingCapabilities.id))} = ${rowId}`)"],
  ])("refuses %s", (body) => {
    expect(lint(body).length).toBeGreaterThan(0);
  });

  it.each([
    ["a projection", "tx.select({ id: bookingCapabilities.id }).from(bookingCapabilities)"],
    ["a sort key", "q.orderBy(bookingCapabilities.id)"],
    ["a qualified sort key", "q.orderBy(schema.bookingCapabilities.id)"],
    [
      "a projection and a sort key in one chain",
      "tx.select({ id: schema.bookingCapabilities.id }).from(bookingCapabilities).where(eq(bookingCapabilities.bookingId, b)).orderBy(schema.bookingCapabilities.id)",
    ],
    ["the SQL name as a whole string", 'const name = "booking_capabilities";'],
    ["a constraint name", "const name = 'booking_capabilities_live_link_idx';"],
    ["the SQL name as a key", "({ booking_capabilities: 90 })"],
    ["a comment", "// eq(bookingCapabilities.id, rowId) in a comment"],
    ["another column", "eq(bookingCapabilities.bookingId, rowId)"],
    ["another table's id", "eq(bookings.id, rowId)"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests alone and reads every source file", () => {
    const body = "eq(bookingCapabilities.id, rowId)";
    expect(lint(body, "src/db/elsewhere.test.ts")).toEqual([]);
    expect(lint(body, "src/app/(token)/ready/[token]/action-helpers.ts")).toHaveLength(1);
  });

  it("lets only the retention prune hand the table on", () => {
    const body = "({ from: bookingCapabilities, id: bookingCapabilities.id })";
    expect(lint(body, PRUNE)).toEqual([]);
    expect(lint("eq(bookingCapabilities.id, rowId)", PRUNE)).toHaveLength(1);
  });

  it.each([DOOR, PRUNE])("still needs the listing for %s", (listed) => {
    expect(refusals({ [listed]: real(listed) }, "bookingLinkDoor")).toEqual([]);
    expect(refusals({ [FILE]: real(listed) }, "bookingLinkDoor").length).toBeGreaterThan(0);
  });

  it("runs without erroring on the door", () => {
    expect(lintFixtures({ [FILE]: real(DOOR) }).errored).toEqual([]);
  });
});
