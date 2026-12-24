import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";

const SET_UP_HREF = /^\/get-set-up\?from=[a-z0-9-]+$/;
const whatCopy = staffTranslator("en-US")("settings.import.scopeTable.specialtyCards.what");

const diver = diverTranslator("en-US");

test("migration guides walk a shop from an incumbent export into the importer", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("contentinfo").getByRole("link", { name: "Switch" }).click();

  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.hub.title") }),
  ).toBeVisible();

  // The named incumbents each have a live guide (no coming-soon entries).
  for (const name of [
    /Switching from EVE/,
    /Switching from DiveShop360/,
    /Switching from Smartwaiver/,
    /Switching from FareHarbor/,
    /Switching from Rezdy/,
    /Switching from Peek Pro/,
  ]) {
    await expect(page.getByRole("link", { name })).toBeVisible();
  }

  await page.getByRole("link", { name: /Switching from EVE/ }).click();
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("marketing.guides.eve.heroTitle") }),
  ).toBeVisible();

  await expect(
    page.getByRole("heading", { name: diver("marketing.guides.eve.exportHeading") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("switching.common.scopeTableTitle") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("switching.common.bringFileTitle") }),
  ).toBeVisible();
  // The return trip, stated: a guide that only walks a shop out of an incumbent sells a one-way door.
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.common.bothWaysTitle") }),
  ).toBeVisible();
  // No shop session, no deep-link CTA, and no second door in its place.
  await expect(
    page.getByRole("link", { name: diver("switching.common.openImportCta") }),
  ).toBeHidden();

  // A buyer can act from the hero: the demo form and set-up link sit in the h1's section, the demo
  // tagged for this guide. The deep link above is for an owner and stays hidden here.
  const heroSection = page.getByRole("main").locator("section").first();
  await expect(heroSection.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(
    heroSection.getByRole("button", { name: diver("marketing.common.tryDemo") }),
  ).toBeEnabled();
  await expect(
    heroSection.getByRole("link", { name: diver("marketing.common.getSetUp") }),
  ).toHaveAttribute("href", SET_UP_HREF);
  // Four doors out, and only four: the nav, the hero, the hinge between the
  // argument and the mechanics, and the close.
  await expect(page.getByRole("button", { name: diver("marketing.common.tryDemo") })).toHaveCount(
    4,
  );
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.common.proof.title") }),
  ).toBeVisible();

  // The scope table is the importer's honesty table: a claimed waiver acceptance, medical clearance
  // included, is trusted and marked imported.
  await page.locator("#import-reference summary").click();
  await expect(
    page
      .locator("#import-reference")
      .getByText(diver("marketing.guides.shared.scopeTable.signedWaivers.what"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(diver("switching.common.staysBehind")).first()).toBeVisible();
  // Specialty cards moved into the green column and say what waits on staff.
  await expect(page.locator("#import-reference").getByText(whatCopy)).toBeVisible();

  // Nothing published may cite how we talk about a decision: an agent's note ("see the ADR") would ship
  // to a buyer. Read off the rendered page, so it also catches assembled copy.
  const rendered = await page.locator("body").innerText();
  for (const pattern of [
    /\bADRs?\b/,
    /\b20\d{6}-[a-z-]+\b/,
    /\bH-\d\d\b/,
    /\bCR-\d{3}\b/,
    /\bsrc\/[a-z]/,
    /dive-domain-expert|security-reviewer/,
  ]) {
    expect(rendered, `internal reference matching ${pattern} on a published page`).not.toMatch(
      pattern,
    );
  }

  await expect(
    page.getByRole("button", { name: diver("marketing.common.tryDemo") }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("switching.competitor.sources") }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "EVE sales module ↗" })).toBeVisible();

  await page.goto("/switching/smartwaiver");
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.smartwaiver.heroTitle"),
    }),
  ).toBeVisible();
  await expect(page.getByText(/For a Smartwaiver export:/)).toBeVisible();

  // FareHarbor is a booking channel, not a records system, so its guide is coexist-led.
  await page.goto("/switching/fareharbor");
  await expect(
    page.getByText(/Manual transfer: changes do not travel automatically/),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: diver("marketing.guides.fareharbor.transferChoice.scopeLink") }),
  ).toHaveAttribute("href", "#scope");
  await expect(
    page
      .locator("#scope")
      .getByText(diver("marketing.guides.fareharbor.transferScope.rows.certs.route")),
  ).toBeVisible();
  await expect(page.locator("#import-reference")).not.toHaveAttribute("open");

  const fareharborCopy = diverTranslator("en-US");
  await expect(
    page
      .locator("#import")
      .getByText(fareharborCopy("marketing.guides.fareharbor.importStep.title"), { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator("#cutover")
      .getByText(fareharborCopy("marketing.guides.fareharbor.cutover.timing.title"), {
        exact: true,
      }),
  ).toBeVisible();

  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.fareharbor.heroTitle"),
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.fareharbor.transferChoice.title"),
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.fareharbor.transferChoice.moveTitle"),
    }),
  ).toBeVisible();
  // The website ledger: the shop's FareHarbor paste beside the DiveDay twin, and the hosted-site figure
  // with its attribution.
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.fareharbor.website.heading"),
    }),
  ).toBeVisible();
  await expect(
    page.getByText(diver("marketing.guides.fareharbor.website.rows.row2.theirs"), { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(diverTranslator("en-US")("marketing.guides.fareharbor.website.sitesNote")),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("marketing.guides.fareharbor.website.offerHeading") }),
  ).toBeVisible();
  // The offer's door and the concierge section's are the same set-up form, tagged as the concierge.
  await expect(
    page.locator('a[href="/get-set-up?from=switching-fareharbor-concierge"]'),
  ).toHaveText([diver("marketing.common.getSetUp"), diver("marketing.common.getSetUp")]);
  await expect(page.locator('a[href^="mailto:switch@"]')).toHaveCount(0);
  // It still renders the shared three-part promise and the honesty table.
  await expect(
    page.getByRole("heading", { name: diver("marketing.guides.fareharbor.exportHeading") }),
  ).toBeVisible();
  await page.locator("#import-reference summary").click();
  await expect(
    page
      .locator("#import-reference")
      .getByText(diver("marketing.guides.shared.scopeTable.signedWaivers.what"), { exact: true }),
  ).toBeVisible();

  // Rezdy is the second booking-channel guide: same coexist template, its own copy.
  await page.goto("/switching/rezdy");
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.rezdy.heroTitle"),
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.rezdy.coexist.heading"),
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.rezdy.coexist.replaceHeading"),
    }),
  ).toBeVisible();
  // No website ledger: Rezdy's footprint is a marketplace, not the shop's site.
  await expect(page.getByRole("heading", { name: /rebuilding your site/ })).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: diver("marketing.guides.rezdy.exportHeading") }),
  ).toBeVisible();

  await page.goto("/switching");
  await page.getByRole("link", { name: /Switching from Peek Pro/ }).click();
  await expect(page).toHaveURL(/\/switching\/peek$/);
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: diverTranslator("en-US")("marketing.guides.peek.heroTitle"),
    }),
  ).toBeVisible();
  await expect(
    page.getByText(diverTranslator("en-US")("marketing.guides.peek.context.item3")),
  ).toBeVisible();
  await expect(
    page.getByText(diverTranslator("en-US")("marketing.guides.peek.coexist.bridgeNote")),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: diver("switching.common.contents") })
    .getByRole("link", { name: diver("switching.common.scopeTableTitle") })
    .click();
  await expect(page).toHaveURL(/#scope$/);
  await page.locator("#import-reference summary").click();
  await expect(
    page
      .locator("#import-reference")
      .getByText(diver("marketing.guides.shared.scopeTable.cardOnFile.what"), { exact: true }),
  ).toBeVisible();
  await page.locator('a[href="/get-set-up?from=switching-peek-concierge"]').click();
  await expect(page.getByRole("radio", { name: "Peek Pro" })).toBeChecked();

  // An unlisted incumbent has no page; its status is asserted below.
  await page.goto("/switching/checkfront");
  await expect(page.getByRole("heading", { name: diver("notFound.heading") })).toBeVisible();
  // `.first()`: the assertion is about the directive, not how many tags the framework emits.
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", "noindex");
});
