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

  it("holds where demo data and test routes read rows, and nowhere else", () => {
    for (const file of ["src/db/seed/x.ts", "src/app/api/test/x/route.ts", "e2e/helpers.ts"]) {
      expect(refused(".limit(1)", file)).toEqual([`${file}:2`]);
    }
    for (const file of ["src/db/trips/x.ts", "src/test/shop-facts/x.test.ts"]) {
      expect(refused(".limit(1)", file)).toEqual([]);
    }
  });

  it("names both fixes in its message", () => {
    const { diagnostics } = lintFixtures({ [FILE]: query(".limit(1)") });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "statedPick");
    expect(refusal?.message).toContain("and then the id");
    expect(refusal?.message).toContain("drop the limit");
  });
});
