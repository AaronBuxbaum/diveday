import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/new-reader.ts";
const lint = (body, file = FILE) =>
  refusals({ [file]: `export async function read(db, rows) {\n${body}\n}\n` }, "queryInLoop");
const ONE = "db.select().from(trips).where(eq(trips.id, row.id))";

describe("queryInLoop", () => {
  it.each([
    ["for…of", `for (const row of rows) { await ${ONE}; }`],
    ["for", `for (let i = 0; i < 3; i += 1) { const row = rows[i]; await ${ONE}; }`],
    ["while", `while (rows.length) { const row = rows.pop(); await ${ONE}; }`],
    ["do", `do { const row = rows.pop(); await ${ONE}; } while (rows.length);`],
    ["a body with no braces", `for (const row of rows) await ${ONE};`],
    ["a branch of the body", `for (const row of rows) { if (row) { await ${ONE}; } }`],
    ["the inner of two loops", `for (const a of rows) for (const row of a) await ${ONE};`],
    ["a mapped callback", `await Promise.all(rows.map(async (row) => { await ${ONE}; }));`],
    [
      "a loop inside a transaction",
      `await db.transaction(async (tx) => { for (const row of rows) await tx.select().from(trips); });`,
    ],
    ["several reads at once", `for (const row of rows) { await Promise.all([${ONE}]); }`],
    ["a ternary", `for (const row of rows) { row.id ? await ${ONE} : []; }`],
    ["a distinct select", `for (const row of rows) await db.selectDistinct().from(trips);`],
    ["a count", `for (const row of rows) await db.$count(trips);`],
    ["a cast handle", `for (const row of rows) await (db as AppDb).select().from(trips);`],
  ])("refuses a read in %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("refuses each read once, however deep the loops nest", () => {
    const body = `for (const a of rows) {\nawait db.select().from(boats);\nfor (const row of a) {\nawait ${ONE};\n}\n}`;
    expect(lint(body)).toEqual([`${FILE}:3`, `${FILE}:5`]);
  });

  it.each([
    [
      "one read before the loop",
      `const all = await db.select().from(trips); for (const row of all) use(row);`,
    ],
    ["the rows a loop walks", `for (const row of await db.select().from(trips)) use(row);`],
    ["a read that says it is fresh", `for (const row of rows) await freshEachTurn(${ONE});`],
    [
      "a transaction of its own per turn",
      `for (const row of rows) await db.transaction(async (tx) => { await tx.select().from(trips); });`,
    ],
    [
      "a write with a subquery",
      `for (const row of rows) await db.update(trips).set(row).where(inArray(trips.id, db.select().from(a)));`,
    ],
    ["a query built and not sent", `for (const row of rows) parts.push(db.select().from(trips));`],
    ["a plain write", `for (const row of rows) await db.insert(trips).values(row);`],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("refuses a read beside a fresh one in the same loop", () => {
    const body = `for (const row of rows) {\nawait freshEachTurn(${ONE});\nawait ${ONE};\n}`;
    expect(lint(body)).toEqual([`${FILE}:4`]);
  });

  it.each(["src/db/a.test.ts", "src/test/db.ts", "src/db/seed/more.ts"])("skips %s", (file) => {
    expect(lint(`for (const row of rows) await ${ONE};`, file)).toEqual([]);
  });

  it("names the fix in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `export async function read(db, rows) {\nfor (const row of rows) await ${ONE};\n}\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "queryInLoop");
    expect(refusal?.message).toMatch(/inArray/);
    expect(refusal?.message).toMatch(/freshEachTurn/);
  });
});
