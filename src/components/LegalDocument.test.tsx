// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LegalDocument, LegalSection, LegalTermList } from "./LegalDocument";
import { MARKETING_EYEBROW_CLASS } from "./ui/typography";

afterEach(cleanup);

function renderDocument() {
  return render(
    <LegalDocument eyebrow="Legal" title="Privacy" updated="As it works today." intro="Intro.">
      <LegalSection heading="Who does what">
        <p>A paragraph of policy.</p>
        <LegalTermList items={[{ term: "Stripe", body: "payments, on the shop's own account" }]} />
      </LegalSection>
    </LegalDocument>,
  );
}

/**
 * The legal pages' eyebrow was the one marketing eyebrow drawn at 12px, beside
 * twenty others in eight files at 14px (K-207). The eyebrow is one spelling now,
 * and the `marketingEyebrow` lint rule is what stops a ninth file typing its own.
 */
describe("the marketing eyebrow", () => {
  it("is the one the legal pages wear", () => {
    renderDocument();
    const eyebrow = screen.getByText("Legal");
    expect(eyebrow).toHaveClass(...MARKETING_EYEBROW_CLASS.split(" "));
    expect(eyebrow).toHaveClass("text-sm");
    expect(eyebrow).not.toHaveClass("text-xs");
  });
});

/**
 * These two pages are read straight through, and they were ending paragraphs
 * on a lone word: "States.", "metrics." and "it." on /privacy at 1280 (K-484).
 * Three of those sit in a term list, whose `<dt>` and `<dd>` are inline in a
 * `<div>` — a line box no `p`/`dd` rule can reach. `text-wrap` inherits, so
 * one `text-pretty` on the reading column covers the intro, every paragraph,
 * every term list and every bullet.
 */
describe("the reading column", () => {
  it("wraps its prose with text-pretty, term lists included", () => {
    renderDocument();
    const column = screen.getByText("Intro.").parentElement;
    expect(column).toHaveClass("text-pretty");
    expect(column).toContainElement(screen.getByText("A paragraph of policy."));
    expect(column).toContainElement(screen.getByText("Stripe"));
  });
});

/** `/privacy#extension` is the Chrome Web Store listing's privacy URL. */
describe("a legal section's anchor", () => {
  it("carries the id another page links to, and clears a sticky header", () => {
    render(
      <LegalSection id="extension" heading="The extension">
        <p>Body.</p>
      </LegalSection>,
    );
    const section = screen.getByRole("heading", { name: "The extension" }).closest("section");
    expect(section).toHaveAttribute("id", "extension");
    expect(section).toHaveClass("scroll-mt-24");
  });

  it("has none unless asked", () => {
    render(
      <LegalSection heading="Plain">
        <p>Body.</p>
      </LegalSection>,
    );
    const section = screen.getByRole("heading", { name: "Plain" }).closest("section");
    expect(section).not.toHaveAttribute("id");
  });
});
