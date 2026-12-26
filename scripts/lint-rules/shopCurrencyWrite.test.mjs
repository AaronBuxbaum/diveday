import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/shop-setup/units.ts";
const IMPORTS = `import { shops } from "@/db/schema";\n`;
const lint = (body, file = FILE) =>
  refusals({ [file]: `${IMPORTS}${body}\n` }, "shopCurrencyWrite");

describe("shopCurrencyWrite", () => {
  it.each([
    [
      "a currency set by name",
      'export const f = (tx, id) => tx.update(shops).set({ currency: "eur" }).where(eq(shops.id, id));',
    ],
    [
      "a currency set in shorthand beside another column",
      "export const f = (tx, id, currency) => tx.update(shops).set({ name: 'Reef', currency });",
    ],
    [
      "a currency set through the namespace",
      'export const f = (tx) => tx.update(schema.shops).set({ currency: "eur" });',
    ],
    [
      "a currency held in a variable first",
      'export const f = (tx) => { const values = { currency: "eur" }; return tx.update(shops).set(values); };',
    ],
    [
      "a variable spread into the write",
      'export const f = (tx) => { const values = { currency: "eur" }; return tx.update(shops).set({ name: "Reef", ...values }); };',
    ],
    ["the table under a second name", "const table = shops;"],
    [
      "a typed patch",
      'export const f = (tx) => { const values: Patch = { currency: "eur" }; return tx.update(shops).set(values); };',
    ],
    [
      "a patch that may change",
      'export const f = (tx) => { let values = { currency: "eur" }; return tx.update(shops).set(values); };',
    ],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("refuses one in a database module", () => {
    expect(
      lint(
        'export const f = (tx) => tx.update(shops).set({ currency: "jpy" });',
        "src/db/shop-setup/shops.ts",
      ),
    ).toEqual(["src/db/shop-setup/shops.ts:2"]);
  });

  it("names the one door in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const f = (tx) => tx.update(shops).set({ currency: "eur" });\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "shopCurrencyWrite");
    expect(refusal?.message).toMatch(/setShopCurrency/);
  });

  it.each([
    [
      "another column of the shop",
      "export const f = (tx) => tx.update(shops).set({ name: 'Reef' });",
    ],
    [
      "the default currency of a terminal",
      "export const f = (tx, t) => tx.update(t).set({ currency: 'eur' });",
    ],
    [
      "a value read off a row that also holds the currency",
      "export const f = async (tx) => { const row = await tx.select({ name: a, currency: b }); return tx.update(shops).set({ name: row.name }); };",
    ],
    ["a list of shops on something else", "const list = props.shops;"],
    [
      "a variable that holds other columns",
      "export const f = (tx, currency) => { const price = { currency }; const values = { name: 'Reef' }; show(price); return tx.update(shops).set(values); };",
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the door itself and the tests alone", () => {
    const body = 'export const f = (tx) => tx.update(shops).set({ currency: "eur" });';
    expect(lint(body, "src/features/shop-setup/shop-currency.ts")).toEqual([]);
    expect(lint(body, "src/features/shop-setup/units.test.ts")).toEqual([]);
  });
});
