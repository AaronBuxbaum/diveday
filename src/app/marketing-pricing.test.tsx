import { isValidElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callComponent } from "@/test/element-of";
import "@/test/harness";

/**
 * The marketing pages outside `/pricing` for the configured offer (ADR 20261108-configured-pricing):
 * `/about`, `/product`, a feature page, the switching hub and a switching guide, and the home
 * page's structured data.
 */

const { HomePage } = await import("./(marketing)/HomePage");
const { AboutPage } = await import("./(marketing)/about/AboutPage");
const { ProductPage } = await import("./(marketing)/product/ProductPage");
const { FeaturePage } = await import("./(marketing)/product/[feature]/FeaturePage");
const { SwitchHubPage } = await import("./(marketing)/switching/SwitchHubPage");
const { MigrationGuidePage, guideMetadata } = await import(
  "./(marketing)/switching/[competitor]/MigrationGuidePage"
);
const { homeSoftwareJsonLd } = await import("./_components/home-json-ld");
const { requestPricingOffer } = await import("@/features/money/pricing-offer");
const { earlyAccessPriceAmount } = await import("@/lib/public-site/marketing");

/** The server components between a page and its words, rendered when met. */
const RENDERED = new Set([
  "HomeBody",
  "HomeHero",
  "AboutBody",
  "ProductBody",
  "FeatureBody",
  "FeaturePageBody",
  "FeatureHero",
  "FeatureIncluded",
  "FeatureQuestions",
  "SwitchHubBody",
  "HubGuideRow",
  "GuideRoute",
  "GuideBody",
  "GuideHero",
  "MarginNotes",
  "FunnelCtas",
]);

/** Every string in a tree: children and string props, the named components rendered. */
async function textOf(node: unknown): Promise<string> {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return (await Promise.all(node.map(textOf))).join(" ");
  if (!isValidElement<Record<string, unknown>>(node)) return "";
  const element = node;
  if (typeof element.type === "function" && RENDERED.has(element.type.name)) {
    return textOf(await callComponent(element));
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(element.props ?? {})) {
    if (key === "className") continue;
    if (key === "children" || typeof value === "string" || Array.isArray(value)) {
      parts.push(await textOf(value));
    }
  }
  return parts.join(" ");
}

type Locale = "en-US" | "es-ES";

const guide = (competitor: string) => (locale: Locale) =>
  MigrationGuidePage({ locale, params: Promise.resolve({ competitor }) });

const pages = {
  about: (locale: Locale) => AboutPage({ locale }),
  product: (locale: Locale) => ProductPage({ locale }),
  payments: (locale: Locale) =>
    FeaturePage({ locale, params: Promise.resolve({ feature: "payments" }) }),
  switching: (locale: Locale) => SwitchHubPage({ locale }),
  rezdy: guide("rezdy"),
  fareharbor: guide("fareharbor"),
  peek: guide("peek"),
};

async function pageText(page: keyof typeof pages, locale: Locale = "en-US") {
  return textOf(await pages[page](locale));
}

/** The claims that hold only against a flat monthly price. */
const FLAT_CLAIMS = /no cut|one flat|takes no percentage|per-booking cut|per-booking fee behind/i;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("with the original monthly-only pricing", () => {
  beforeEach(() => {
    vi.stubEnv("PRICING_MONTHLY_CENTS", "9900");
    vi.stubEnv("PRICING_BASIS_POINTS", "0");
  });
  it("/about keeps its story and standards without repeated commercial terms", async () => {
    const text = await pageText("about");
    expect(text).toContain("That story is why we built DiveDay");
    expect(text).toContain("wet clipboard");
    expect(text).toContain("See pricing");
    expect(text).toContain("/pricing#export");
    expect(text).not.toMatch(/\$99|One price covers|shuts down/);
  });

  it("/product states the price while features link to the plan", async () => {
    const line = "One flat price of $99 per location / month, and no cut of your bookings.";
    expect(await pageText("product")).toContain(line);
    const text = await pageText("payments");
    expect(text).not.toContain(line);
    expect(text).toContain("Included in your shop’s plan.");
    expect(text.match(/\/pricing\b/g)).toHaveLength(1);
    expect(text).not.toContain("/pricing#export");
    // The feature page's close is the two doors alone (B09/B15): the price
    // stands once, under its hero.
    expect(text).not.toContain("with every feature in it");
    expect(text).toContain(
      "DiveDay’s software fee is billed monthly, separately from each guest’s payment.",
    );
    expect(text).toContain("No. DiveDay is one flat monthly price.");
    expect(text).not.toContain("card money");
  });

  it("the switching pages state our price without promising savings against a rival", async () => {
    expect(await pageText("switching")).toContain("Switching from Peek Pro");
    for (const guide of ["rezdy", "fareharbor", "peek"] as const) {
      const text = await pageText(guide);
      expect(text).toContain(
        "One flat price of $99 per location / month, and no cut of your bookings.",
      );
      expect(text).not.toMatch(/leave the .*fee.*behind|around 6%/i);
      const metadata = await guideMetadata({
        locale: "en-US",
        params: Promise.resolve({ competitor: guide }),
      });
      expect(JSON.stringify(metadata)).not.toMatch(FLAT_CLAIMS);
    }
  });

  it("the home page's structured data carries today's offer", async () => {
    expect(homeSoftwareJsonLd(await requestPricingOffer()).offers).toEqual({
      "@type": "Offer",
      price: earlyAccessPriceAmount,
      priceCurrency: "USD",
    });
  });
});

describe("with default percentage pricing", () => {
  beforeEach(() => {
    vi.stubEnv("PRICING_MONTHLY_CENTS", "");
    vi.stubEnv("PRICING_BASIS_POINTS", "");
  });

  it("gives the monthly-only offer today's words", async () => {
    vi.stubEnv("PRICING_BASIS_POINTS", "0");
    vi.stubEnv("PRICING_MONTHLY_CENTS", "9900");
    expect(await pageText("about")).toContain("See pricing");
    expect(await pageText("payments")).toContain("No. DiveDay is one flat monthly price.");
    expect(await pageText("rezdy")).toContain(
      "One flat price of $99 per location / month, and no cut of your bookings.",
    );
  });

  it("keeps the homepage demo note without the percentage price sentence", async () => {
    const text = await textOf(await HomePage({ locale: "en-US" }));
    expect(text).toContain(
      "The demo opens a working sample shop in one click. No sign-up and no card.",
    );
    expect(text).not.toContain("1% when you record a payment, with no monthly fee.");
  });

  it("gives the percentage offer its own terms on /about, /product and a feature page", async () => {
    const about = await pageText("about");
    expect(about).toContain("See pricing");
    expect(about).not.toMatch(/1%|\$99|shuts down/);

    const product = await pageText("product");
    expect(product).toContain(
      "1% of money recorded as received in DiveDay, cash included, with no monthly fee.",
    );
    expect(product).not.toMatch(FLAT_CLAIMS);

    const payments = await pageText("payments");
    expect(payments).toContain(
      "1% of money recorded as received in DiveDay, cash included, with no monthly fee.",
    );
    expect(payments).toContain("DiveDay’s 1% is billed to you once a month");
    expect(payments).toContain(
      "Yes. 1% of money recorded as received in DiveDay, cash included, with no monthly fee.",
    );
    expect(payments).not.toMatch(FLAT_CLAIMS);
    expect(payments).not.toContain("$99");
    expect(payments).toContain(
      "Online card payments count automatically; record cash and external payments when received.",
    );
    expect(payments).not.toContain("card money taken through DiveDay");
  });

  it("follows a base fee", async () => {
    vi.stubEnv("PRICING_BASIS_POINTS", "300");
    vi.stubEnv("PRICING_MONTHLY_CENTS", "2900");
    expect(await pageText("about")).not.toContain("$29");
    expect(await pageText("payments")).toContain(
      "recorded as received in DiveDay, cash included, plus $29 a month.",
    );
    expect(await pageText("about")).toContain("See pricing");
  });

  it("states the percentage offer beside the same honest switching comparison", async () => {
    const hub = await pageText("switching");
    expect(hub).toContain("Switching from Peek Pro");
    expect(hub).not.toMatch(FLAT_CLAIMS);
    for (const guide of ["rezdy", "fareharbor", "peek"] as const) {
      const text = await pageText(guide);
      expect(text).toContain(
        "1% of money recorded as received in DiveDay, cash included, with no monthly fee.",
      );
      expect(text).not.toMatch(FLAT_CLAIMS);
      const metadata = await guideMetadata({
        locale: "en-US",
        params: Promise.resolve({ competitor: guide }),
      });
      expect(JSON.stringify(metadata)).not.toMatch(FLAT_CLAIMS);
    }
  });

  it("says the percentage offer’s terms in es-ES", async () => {
    const about = await pageText("about", "es-ES");
    expect(about).toContain("Ver precios");
    expect(about).not.toMatch(/2\s?%|\$99/);
    const payments = await pageText("payments", "es-ES");
    expect(payments).toMatch(/Sí\. El 1\s?%/);
    expect(payments).toContain("Los pagos con tarjeta en línea cuentan automáticamente");
    expect(payments).not.toContain("DiveDay es un precio mensual fijo");
    const rezdy = await pageText("rezdy", "es-ES");
    expect(rezdy).toMatch(
      /El 1\s?% del dinero registrado como recibido en DiveDay, incluido el efectivo, sin cuota mensual/,
    );
    expect(rezdy).not.toContain("comisión por reserva y toma");
    expect(rezdy).not.toContain("O deja atrás la cuota mensual");
  });

  it("leaves the percentage offer’s structured data without an Offer", async () => {
    expect(homeSoftwareJsonLd(await requestPricingOffer()).offers).toBeUndefined();
  });
});

it.each(["en-US", "es-ES"] as const)(
  "keeps ordinary features focused on the product in %s",
  async (locale) => {
    for (const feature of ["website", "certifications", "messages", "schedule", "rental-gear"]) {
      const text = await textOf(FeaturePage({ locale, params: Promise.resolve({ feature }) }));
      expect(text).toContain(
        locale === "en-US" ? "Included in your shop’s plan." : "Incluido en el plan de tu centro.",
      );
      expect(text.match(/\/pricing\b/g)).toHaveLength(1);
      expect(text).not.toMatch(/#export|2\s?%|\$99|shuts down/);
    }
  },
);
