import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/money/order-tidy.ts";
const IMPORTS = `import { orders } from "@/db/schema";\nimport { orderTransitionAllowed } from "@/lib/money/order-transition";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "orderStatusWrite");

describe("orderStatusWrite", () => {
  it.each([
    ["a status set by hand", 'export const f = (tx) => tx.update(orders).set({ status: "void" });'],
    ["a shorthand status", "export const f = (tx, status) => tx.update(orders).set({ status });"],
    ["a patch passed whole", "export const f = (tx, patch) => tx.update(orders).set(patch);"],
    [
      "a spread patch",
      "export const f = (tx, patch, now) => tx.update(orders).set({ ...patch, updatedAt: now });",
    ],
  ])("refuses %s where nothing asks the transition table", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:3`]);
  });

  it("refuses a status written beside a question asked in another function", () => {
    const body = [
      'export const allowed = (order) => orderTransitionAllowed(order.status, "void", "counter");',
      "export async function f(tx) {",
      '  await tx.update(orders).set({ status: "void" });',
      "}",
    ].join("\n");
    expect(lint(body)).toEqual([`${FILE}:5`]);
  });

  it.each([
    [
      "a renamed import",
      `import { orders as sales } from "@/db/schema";\nexport const f = (tx) => tx.select().from(sales);`,
      `${FILE}:3`,
    ],
    ["an alias of the table", "const sales = orders;", `${FILE}:3`],
    [
      "a status write through the schema namespace",
      `import * as schema from "@/db/schema";\nexport const f = (tx) => tx.update(schema.orders).set({ status: "paid" });`,
      `${FILE}:4`,
    ],
  ])("refuses %s", (_name, body, line) => {
    expect(lint(body)).toEqual([line]);
  });

  it("names the transition table in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const f = (tx) => tx.update(orders).set({ status: "void" });\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "orderStatusWrite");
    expect(refusal?.message).toMatch(/@\/lib\/money\/order-transition/);
  });

  it("leaves a status write alone in a function that asks the table first", () => {
    const body = [
      "export async function f(tx, order, now) {",
      '  if (!orderTransitionAllowed(order.status, "void", "counter")) return null;',
      '  return tx.update(orders).set({ status: "void", voidedAt: now });',
      "}",
    ].join("\n");
    expect(lint(body)).toEqual([]);
  });

  it.each([
    [
      "a write of other columns",
      "export const f = (tx, now) => tx.update(orders).set({ paidAt: now });",
    ],
    ["a read", "export const f = (db) => db.select({ status: orders.status }).from(orders);"],
    [
      "an insert, which opens the order",
      'export const f = (tx, row) => tx.insert(orders).values({ ...row, status: "open" });',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/db/seed/orders.ts",
    "src/db/money/orders.test.ts",
    "src/test/shop-facts/orders.ts",
  ])("leaves %s alone", (file) => {
    expect(
      lint('export const f = (tx) => tx.update(orders).set({ status: "void" });', file),
    ).toEqual([]);
  });
});
