import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/test/shop-facts/x.ts";
const query = (chain) => `export const q = (db, t) =>\n  db.select().from(t)\n    ${chain};\n`;
const refused = (chain, file = FILE) => refusals({ [file]: query(chain) }, "statedPick");

describe("statedPick", () => {
  it.each([
    ["a bare pick", ".limit(1)"],
    ["a pick behind a where", ".where(eq(t.shopId, shopId)).limit(1)"],
    ["a pick behind a join", ".innerJoin(u, eq(u.id, t.uId)).where(x).limit(1)"],
    ["a locked pick", ".where(eq(t.status, 'held')).limit(1).for('update')"],
  ])("refuses %s", (_name, chain) => {
    expect(refused(chain)).toEqual([`${FILE}:2`]);
  });

  it.each([
    ["an ordered pick", ".where(x).orderBy(t.name, t.id).limit(1)"],
    ["an order after the where clause names the key", ".orderBy(asc(t.title)).limit(1)"],
    ["a unique lookup with no limit", ".where(eq(t.id, id))"],
    ["a page of rows", ".limit(6)"],
  ])("leaves %s alone", (_name, chain) => {
    expect(refused(chain)).toEqual([]);
  });

  it.each([
    ["an id alone", ".where(x).orderBy(t.id).limit(1)"],
    ["a foreign id alone", ".where(x).orderBy(t.bookingId).limit(1)"],
    ["an id alone, ascending", ".orderBy(asc(t.personId)).limit(1)"],
  ])("refuses a pick ordered by %s", (_name, chain) => {
    expect(refused(chain)).toEqual([`${FILE}:3`]);
  });

  it.each([
    ["a meaningful key, then the id", ".orderBy(t.title, t.id).limit(1)"],
    ["the mark order helper", ".orderBy(...oldestMarkFirst(t)).limit(1)"],
    ["an id-only lock order that picks nothing", ".where(x).orderBy(asc(t.id)).for('update')"],
    ["a non-id key alone", ".orderBy(t.sequence).limit(1)"],
  ])("leaves a pick ordered by %s alone", (_name, chain) => {
    expect(refused(chain)).toEqual([]);
  });

  it("holds where demo data and test routes read rows, and nowhere else", () => {
    for (const file of ["src/db/seed/x.ts", "src/app/api/test/x/route.ts", "e2e/helpers.ts"]) {
      expect(refused(".limit(1)", file)).toEqual([`${file}:2`]);
    }
    for (const file of ["src/db/trips/x.ts", "src/test/shop-facts/x.test.ts"]) {
      expect(refused(".limit(1)", file)).toEqual([]);
    }
  });

  it("asks for the order the pick means, never an id alone, in both messages", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: query(".limit(1)"),
      "src/db/seed/x.ts": query(".orderBy(t.bookingId).limit(1)"),
    });
    const messages = diagnostics
      .filter((diagnostic) => diagnostic.rule === "statedPick")
      .map((diagnostic) => diagnostic.message);
    const unordered = messages.find((message) => message.includes("no stated order"));
    const idOnly = messages.find((message) => message.includes("ordered by an id alone"));
    expect(unordered).toContain("Order by what the pick means");
    expect(unordered).toContain("never by an id alone");
    expect(unordered).toContain("drop the limit");
    expect(idOnly).toContain("ordered by an id alone");
    expect(idOnly).toContain("keep the id last");
  });
});
