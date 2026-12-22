export type ShopTaxFacts = {
  taxEnabled: boolean;
  pricesIncludeTax: boolean | null;
  addressCountry: string | null;
  currency: string;
};

export type ChargeTax = { taxEnabled: boolean; taxInclusive: boolean };

const TAX_ON_TOP_COUNTRIES = new Set(["US", "CA"]);
const TAX_ON_TOP_CURRENCIES = new Set(["usd", "cad"]);

const VAT_COUNTRIES = new Set(
  (
    "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE " +
    "GB NO CH IS TR ZA EG KE TZ MU SC MZ TH PH ID VN MX CR CO EC GT CL AR UY FJ BS BB AE SA OM BH"
  ).split(" "),
);
const GST_COUNTRIES = new Set(["AU", "NZ", "SG", "IN", "MV", "BZ", "PG"]);

export type TaxName = "vat" | "gst" | "tax";

function countryOf(shop: Pick<ShopTaxFacts, "addressCountry">): string | null {
  return shop.addressCountry?.trim().toUpperCase() || null;
}

/** Outside the US and Canada a listed price includes tax. A shop with no address yet goes by its currency. */
export function pricesIncludeTaxByDefault(
  shop: Pick<ShopTaxFacts, "addressCountry" | "currency">,
): boolean {
  const country = countryOf(shop);
  return country
    ? !TAX_ON_TOP_COUNTRIES.has(country)
    : !TAX_ON_TOP_CURRENCIES.has(shop.currency.toLowerCase());
}

export function shopPricesIncludeTax(shop: Omit<ShopTaxFacts, "taxEnabled">): boolean {
  return shop.pricesIncludeTax ?? pricesIncludeTaxByDefault(shop);
}

export function chargeTax(shop: ShopTaxFacts): ChargeTax {
  return {
    taxEnabled: shop.taxEnabled,
    taxInclusive: shop.taxEnabled && shopPricesIncludeTax(shop),
  };
}

export function taxAddedCents(charge: { taxInclusive: boolean }, taxCents: number | null): number {
  return charge.taxInclusive ? 0 : (taxCents ?? 0); // mutation-ok: both sides of the fallback are 0, so ?? and || agree
}

export type TaxLine = "checkout" | "none" | TaxName;

export function taxLineFor(shop: ShopTaxFacts): TaxLine {
  const { taxEnabled, taxInclusive } = chargeTax(shop);
  if (!taxEnabled) return "none";
  return taxInclusive ? taxNameFor(shop) : "checkout";
}

export function includedTaxName(line: TaxLine): TaxName | null {
  return line === "checkout" || line === "none" ? null : line;
}

function taxNameFor(shop: Pick<ShopTaxFacts, "addressCountry">): TaxName {
  const country = countryOf(shop);
  if (country && VAT_COUNTRIES.has(country)) return "vat";
  return country && GST_COUNTRIES.has(country) ? "gst" : "tax";
}
