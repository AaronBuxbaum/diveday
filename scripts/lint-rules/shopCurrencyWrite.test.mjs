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
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the door itself and the tests alone", () => {
    const body = 'export const f = (tx) => tx.update(shops).set({ currency: "eur" });';
    expect(lint(body, "src/features/shop-setup/shop-currency.ts")).toEqual([]);
    expect(lint(body, "src/features/shop-setup/units.test.ts")).toEqual([]);
  });
});
