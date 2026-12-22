import { describe, expect, it } from "vitest";
import { chargeTax, includedTaxName, shopPricesIncludeTax, taxAddedCents, taxLineFor } from "./tax";

const shop = { taxEnabled: true, pricesIncludeTax: null, addressCountry: "ES", currency: "eur" };

it("names only a tax that is inside the price", () => {
  expect(includedTaxName("vat")).toBe("vat");
  expect(includedTaxName("tax")).toBe("tax");
  expect(includedTaxName("checkout")).toBeNull();
  expect(includedTaxName("none")).toBeNull();
});

describe("shopPricesIncludeTax", () => {
  it.each([
    ["US", "usd", false],
    ["CA", "cad", false],
    ["us", "usd", false],
    ["ES", "eur", true],
    ["AU", "aud", true],
    // Dive shops in Honduras and Bonaire price in dollars.
    ["HN", "usd", true],
    ["BQ", "usd", true],
  ])("follows the country: %s in %s", (addressCountry, currency, included) => {
    expect(shopPricesIncludeTax({ pricesIncludeTax: null, addressCountry, currency })).toBe(
      included,
    );
  });

  it.each([
    ["usd", false],
    ["cad", false],
    ["eur", true],
  ])("goes by the currency %s until the shop has an address", (currency, included) => {
    for (const addressCountry of [null, "", " "]) {
      expect(shopPricesIncludeTax({ pricesIncludeTax: null, addressCountry, currency })).toBe(
        included,
      );
    }
  });

  it("takes the shop's own answer over its country", () => {
    expect(shopPricesIncludeTax({ ...shop, pricesIncludeTax: false })).toBe(false);
    expect(shopPricesIncludeTax({ ...shop, addressCountry: "US", pricesIncludeTax: true })).toBe(
      true,
    );
  });
});

it("never calls a charge tax-inclusive while tax is off", () => {
  expect(chargeTax({ ...shop, taxEnabled: false })).toEqual({
    taxEnabled: false,
    taxInclusive: false,
  });
  expect(chargeTax(shop)).toEqual({ taxEnabled: true, taxInclusive: true });
});

it("adds tax over the asks only when the prices left it out", () => {
  expect(taxAddedCents({ taxInclusive: false }, 1_800)).toBe(1_800);
  expect(taxAddedCents({ taxInclusive: false }, null)).toBe(0);
  expect(taxAddedCents({ taxInclusive: true }, 1_800)).toBe(0);
});

it("names an included tax as the shop's divers do", () => {
  expect(taxLineFor(shop)).toBe("vat");
  expect(taxLineFor({ ...shop, addressCountry: "nz" })).toBe("gst");
  expect(taxLineFor({ ...shop, addressCountry: "HN" })).toBe("tax");
  expect(taxLineFor({ ...shop, addressCountry: null })).toBe("tax");
});

it("says tax is added at checkout only where it is, and nothing while tax is off", () => {
  expect(taxLineFor({ ...shop, addressCountry: "US" })).toBe("checkout");
  expect(taxLineFor({ ...shop, taxEnabled: false })).toBe("none");
});
