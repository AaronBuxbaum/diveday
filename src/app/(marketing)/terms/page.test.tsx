import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { anElement, callComponent } from "@/test/element-of";
import "@/test/harness";
import { everyElement } from "@/test/server-tree";

/** /terms's percent-plan clause (ADR 20261108-configured-pricing). */

vi.mock("@/app/actions/demo", () => ({ enterDemoAction: async () => {} }));

const { TermsPage } = await import("./TermsPage");
const { PrivacyPage } = await import("../privacy/PrivacyPage");

/** Every string in a rendered tree, props named `items` and `children` included. */
async function textOf(node: unknown): Promise<string> {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return (await Promise.all(node.map(textOf))).join(" ");
  if (!isValidElement(node)) return "";
  const element = anElement(node);
  const props = element.props;
  const items = Array.isArray(props.items)
    ? z
        .array(z.union([z.string(), z.looseObject({ term: z.string(), body: z.string() })]))
        .parse(props.items)
        .map((item) => (typeof item === "string" ? item : `${item.term} ${item.body}`))
    : [];
  const heading = typeof props.heading === "string" ? props.heading : "";
  return [heading, ...items, await textOf(props.children)].join(" ");
}

async function legalText(locale: "en-US" | "es-ES" = "en-US", pageComponent = TermsPage) {
  const body = everyElement(anElement(pageComponent({ locale })).props.children).find(
    (child) => "locale" in child.props,
  );
  if (!body) throw new Error("no legal body in the page");
  return textOf(await callComponent(body));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/terms percent-plan clause", () => {
  it("states the fee, what counts, refunds, the statement, who pays and the notice", async () => {
    const text = await legalText();
    expect(text).toContain("Plans priced as a percentage of recorded collections");
    expect(text).toContain("1% of the money your shop records as received in DiveDay");
    expect(text).toContain("Your subscription keeps the rate and monthly fee you agreed to.");
    for (const excluded of ["tips", "tax", "pass-through charges", "cash", "imported"]) {
      expect(text).toContain(excluded);
    }
    expect(text).toContain("Refunds");
    // Issue 3024: a refund recorded after a statement closed is credited, not lost.
    expect(text).toContain("at the rate and rounding of its original statement");
    expect(text).not.toContain("not credited");
    expect(text).toContain("only the later balance counts when it arrives");
    expect(text).toContain("Packages count once at sale");
    expect(text).toContain("Without a separate tax breakdown, the recorded amount counts in full");
    expect(text).toContain("Unused fee credit carries forward in the same currency");
    expect(text).toContain("Each fee is charged in its own currency");
    expect(text).not.toContain("USD only");
    expect(text).not.toContain("percentage of card payments");
    expect(text).toContain("statement");
    expect(text).toContain("never the diver");
    expect(text).toContain("30 days");
  });

  it("keeps agreed percentage terms when the public offer is monthly-only", async () => {
    vi.stubEnv("PRICING_MONTHLY_CENTS", "9900");
    vi.stubEnv("PRICING_BASIS_POINTS", "0");
    expect(await legalText()).toContain(
      "The percentage and any monthly base fee agreed for your shop",
    );
  });

  it("follows the configured rate and base fee, independently of visitor state", async () => {
    vi.stubEnv("PRICING_BASIS_POINTS", "250");
    vi.stubEnv("PRICING_MONTHLY_CENTS", "2900");
    const text = await legalText();
    expect(text).toContain("2.5% of the money your shop records as received in DiveDay");
    expect(text).toContain("with a base fee of $29 each month");
    expect(text).toContain("the amount in your shop’s own currency that Settings shows");
  });

  it("says the same in es-ES", async () => {
    const text = await legalText("es-ES");
    expect(text).toContain("Planes con precio en un porcentaje de los cobros registrados");
    expect(text).toMatch(/el 1\s?% del dinero que tu centro registra como recibido/);
    expect(text).toContain("nunca el buceador");
    expect(text).toContain("incluidos el efectivo y los pagos externos");
    expect(text).toContain("Cada tarifa se cobra en su propia moneda");
    expect(text).toContain("30 días");
  });
});

describe.each([
  ["terms", TermsPage],
  ["privacy", PrivacyPage],
] as const)("/%s confirmed governing law", (_name, pageComponent) => {
  it.each(["en-US", "es-ES"] as const)(
    "renders Massachusetts law with the operator and address in %s",
    async (locale) => {
      const text = await legalText(locale, pageComponent);
      expect(text).toContain("Pseudorandom LLC");
      expect(text).toContain("12851 Capital St, Suite 100, Oak Park, MI 48237");
      expect(text).toContain(
        locale === "en-US" ? "Massachusetts law governs" : "leyes de Massachusetts",
      );
    },
  );
});
