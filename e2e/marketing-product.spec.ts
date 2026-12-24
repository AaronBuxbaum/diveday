// `/product`, pricing's place in the path to it, and the feature pages under it.

import { e2eBuildEnv } from "../scripts/e2e-build-env.mjs";
import { heroPriceLine } from "../src/app/_components/hero-price-line";
import { offerFigure } from "../src/app/(marketing)/pricing/faq";
import { planCopyParams } from "../src/features/money/billing";
import { pricingConfig } from "../src/features/money/pricing-flags";
import { diverTranslator } from "../src/i18n/messages";
import { configuredPricing } from "../src/lib/money/billing/pricing-plans";
import { FEATURE_PAGE_SLUGS, featurePagePath } from "../src/lib/public-site/feature-pages";
import { capabilityGroup, productCapabilityIndex } from "../src/lib/public-site/marketing";
import { expect, test } from "./fixtures";

const diver = diverTranslator("en-US");

const lockNoteCopy = diverTranslator("en-US")("marketing.pricing.lockNote");

const waiversDemoNoteCopy = diverTranslator("en-US")("marketing.featureChrome.demoNote", {
  place: diverTranslator("en-US")("marketing.featurePages.waivers.demoPlace"),
});

/** The offer the e2e build serves (`PRICING_*` in `e2eBuildEnv`). */
const offerConfig = pricingConfig(e2eBuildEnv());

const offer = configuredPricing(offerConfig);

/** That offer as the copy's figures. */
const offerParams = planCopyParams(offer, "en-US");

/** The price line a hero renders under its doors for that offer. */
const offerHeroLine = heroPriceLine(diverTranslator("en-US"), offer, "en-US");

/** The same door as a CSS selector, for counting them in a band. */
const SET_UP_DOOR = 'a[href^="/get-set-up?from="]';

test("public marketing pages lead to the product and pricing details", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: diver("marketing.home.heroTitle"),
    }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: diver("nav.product") }).first()).toBeVisible();
  await expect(
    page.getByRole("link", { name: diver("marketing.pricing.heroTitle") }).first(),
  ).toBeVisible();

  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("marketing.home.exportTitle") }),
  ).toBeVisible();
  // The importer's preview is drawn once on the site, on the switching hub.
  await expect(page.getByRole("img", { name: /import preview/i })).toHaveCount(0);
  await expect(
    page.getByText(diverTranslator("en-US")("marketing.home.exportDescription1"), { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: diverTranslator("en-US")("marketing.common.recordsLink") }),
  ).toHaveAttribute("href", "/pricing#export");

  await page
    .getByRole("link", { name: diver("nav.product") })
    .first()
    .click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: diver("marketing.product.heroTitle"),
    }),
  ).toBeVisible();
  // The hub is the directory of the feature pages (H-20261005-public-pages-sell); the offline claim
  // lives only on the page it is about.
  await page
    .getByRole("main")
    .getByRole("link", { name: /^Boat manifest and roll call/ })
    .click();
  await expect(page).toHaveURL(/\/product\/boat-manifest$/);
  // The hero's lede, beside the screen.
  await expect(
    page
      .getByRole("main")
      .locator("section")
      .first()
      .getByText(/saves the next two days’ manifests/),
  ).toBeVisible();

  // Re-checked from a fresh `goto`, against a directly rendered document as well as a client
  // navigation. The load-gated `goto` is the navigation's own completion, not a guessed interval.
  await page.goto("/product");
  // One group per feature page under its row of the directory, then the groups no page owns.
  const fullList = page.locator("#full-list");
  await expect(
    fullList.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.product.runningTheShop"),
      exact: true,
    }),
  ).toBeVisible();
  await expect(fullList.locator("summary").filter({ hasText: /^Your records/ })).toBeVisible();
  // The product hero's budget: demo and set-up are its two doors; the price is a fact under them.
  const productMain = page.getByRole("main");
  const productHero = productMain.locator("section").first();
  await expect(productHero.locator("button:not([disabled])")).toHaveCount(1);
  await expect(productHero.getByRole("link")).toHaveCount(1);
  const productHeroPrice = productHero.getByText(offerHeroLine, { exact: true });
  await expect(productHeroPrice).toBeVisible();
  await expect(productHeroPrice.locator("a, button")).toHaveCount(0);
  await expect(
    productHero.getByText(diverTranslator("en-US")("marketing.product.heroDescription")),
  ).toBeVisible();
  // Three demo doors: the nav, the hero (proof above the fold), and the closing band.
  await expect(page.getByRole("button", { name: diver("marketing.common.tryDemo") })).toHaveCount(
    3,
  );

  // Scoped through `<main>`: a previous route's hidden `input[name="source"]` stays in the DOM under
  // Activity, and a raw `page.locator` would count it.
  await expect(productMain.locator('input[name="source"][value="product-mid"]')).toHaveCount(0);
  await expect(productMain.locator('input[name="source"][value="product-index"]')).toHaveCount(0);
  await expect(productMain.locator('input[name="source"][value="product"]')).toHaveCount(2);
  await expect(productMain.locator(SET_UP_DOOR)).toHaveCount(2);
  await expect(productMain.locator('a[href^="/onboard"]')).toHaveCount(0);

  // The index is a reference, so it is closed at rest: a count under each feature page's row.
  const indexGroups = fullList.locator("details");
  await expect(indexGroups).toHaveCount(productCapabilityIndex.length);
  const firstGroup = indexGroups.first();
  const firstLine = firstGroup.locator("li").first();
  await expect(firstLine).toBeHidden();
  // Opened with the keyboard: `<summary>` is focusable and Enter toggles it natively.
  await firstGroup.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(firstLine).toBeVisible();

  // The one-list band's migration-guide door: its destination and tag are pinned.
  await expect(
    productMain.getByRole("link", {
      name: `${diverTranslator("en-US")("marketing.product.oneList.movingLink")} →`,
      exact: true,
    }),
  ).toHaveAttribute("href", "/switching?from=product-one-list");

  await page
    .getByRole("link", { name: diver("marketing.pricing.heroTitle") })
    .first()
    .click();
  const pricingHero = page.getByRole("main").locator("section").first();
  await expect(
    pricingHero.getByRole("heading", {
      level: 1,
      name: diverTranslator("en-US")("marketing.pricing.heroTitle"),
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("marketing.pricing.notes.title"), exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Notes on the invoice" })).toHaveCount(0);
  const { figure, cadence } = offerFigure(diverTranslator("en-US"), offer, "en-US");
  await expect(pricingHero.getByText(figure, { exact: true })).toBeVisible();
  await expect(pricingHero.getByText(cadence, { exact: true })).toBeVisible();
  // The lock restates a binding commitment (H-20260724-public-founding-shop-price) directly under the
  // number it qualifies, the fine-print slot a burned buyer scans for the catch.
  await expect(page.getByText(lockNoteCopy)).toBeVisible();
  // The price note, once, with the fee from the configured offer, never a figure in the bundle
  // (ADR 20261124-free-shops-no-trial). There is no trial, so no timed window anywhere.
  const priceNote = page.getByText(
    diverTranslator("en-US")("marketing.pricing.priceNote", offerParams),
    { exact: true },
  );
  await expect(priceNote).toHaveCount(1);
  await expect(page.getByText(/free for 2 weeks|two-week trial|paid plan/i)).toHaveCount(0);
  await expect(page.getByText(/Card fees are Stripe’s|Payment-processing fees/)).toHaveCount(0);
  // The offline claim lives on the boat manifest page, not in this FAQ.
  await expect(page.getByRole("heading", { name: "Does the manifest work offline?" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("heading", { name: diver("marketing.pricing.faq.crewSize.question") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("marketing.pricing.faq.setupTime.question") }),
  ).toBeVisible();

  // The comparison counts FareHarbor and DiveDay the same way, sources beside the figures.
  const pricingCopy = diverTranslator("en-US");
  await expect(
    page.getByRole("heading", { name: pricingCopy("marketing.pricing.compare.title") }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /What moving off FareHarbor looks like/ }),
  ).toHaveAttribute("href", "/switching/fareharbor");
  await expect(
    page.getByRole("slider", { name: pricingCopy("marketing.pricing.compare.sliderLabel") }),
  ).toBeVisible();
  for (const key of ["shopSize", "diverApp", "printedManifest", "devices", "currency"] as const) {
    await expect(
      page.getByRole("heading", { name: pricingCopy(`marketing.pricing.faq.${key}.question`) }),
    ).toBeVisible();
  }
  // The objection layer answers the deal-killers, never putting our weakest framing in the reader's
  // mouth (docs/product/marketing.md, "Concede the facts; never apologize for them").
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.pricing.dataExit.title"),
    }),
  ).toBeVisible();
  // Three, each with the shared label: the nav, the hero and the close.
  await expect(page.getByRole("button", { name: diver("marketing.common.tryDemo") })).toHaveCount(
    3,
  );

  // The export band's door into the demo is link weight, so the count above does not move, and tagged
  // by name so a typo fails here rather than opening a new bucket (src/lib/reports/funnel.ts).
  const exportForm = page
    .getByRole("main")
    .locator("form")
    .filter({
      has: page.getByRole("button", {
        name: diverTranslator("en-US")("marketing.pricing.dataExit.door"),
      }),
    });
  const exportDoor = exportForm.getByRole("button");
  await expect(exportDoor).toBeVisible();
  await expect(exportDoor).not.toHaveClass(/(^|\s)bg-primary(\s|$)/);
  await expect(exportForm.locator('input[name="source"]')).toHaveValue("pricing-export");
  await expect(exportForm.locator('input[name="role"]')).toHaveValue("owner");

  // The demo leads: first in the DOM, primary weight, decided once in FunnelCtas. The notes above end
  // in a reference link, not a door.
  const priceHeroDoors = pricingHero
    .locator("a, button")
    .filter({ hasText: /^(Try the live demo|Get set up)$/ });
  await expect(priceHeroDoors.first()).toHaveText(diver("marketing.common.tryDemo"));
  await expect(priceHeroDoors.nth(1)).toHaveText(diver("marketing.common.getSetUp"));
  // The price note is a sentence, not a third door: it states the fact rather than linking it.
  await expect(priceNote.locator("a, button")).toHaveCount(0);

  // The page closes on the number it opened with, at a door tagged apart from the hero's.
  await expect(
    page.getByRole("heading", {
      name: diver("marketing.pricing.closingTitle"),
    }),
  ).toBeVisible();
  const pricingMain = page.getByRole("main");
  // Visible, not merely present: `toHaveCount` passes on a `display:none` anchor.
  await expect(
    pricingMain.getByRole("link", { name: diver("marketing.common.getSetUp") }).last(),
  ).toBeVisible();
  await expect(pricingMain.locator(SET_UP_DOOR)).toHaveCount(2);
  // The demo is offered at the close too, tagged for that position.
  const closingBand = pricingMain.locator("section").last();
  await expect(
    closingBand.getByRole("button", { name: diver("marketing.common.tryDemo") }),
  ).toBeEnabled();
  await expect(closingBand.locator('input[name="source"]')).toHaveValue("pricing-close");

  // The switching guides' door out of the FAQ; a row missing half its href/label pair renders nothing.
  await expect(page.getByRole("link", { name: "Browse the switching guides →" })).toHaveAttribute(
    "href",
    "/switching",
  );
});

/**
 * **One primary control per screen** (docs/product/marketing.md), held across every screen of
 * `/product`. Every enabled `<button>` on this page is the demo submit, so the budget is countable
 * without reading a class name, and a second primary in any band fails here.
 */
test("/product holds one primary per screen across both of its doors", async ({ page }) => {
  await page.goto("/product");
  const main = page.getByRole("main");

  // The nav's demo door is outside `<main>` and secondary weight.
  await expect(main.locator("button:not([disabled])")).toHaveCount(2);

  const sections = main.locator("section");
  const sectionCount = await sections.count();
  expect(sectionCount).toBeGreaterThanOrEqual(3);
  for (let index = 0; index < sectionCount; index += 1) {
    const band = sections.nth(index);
    const primaries = await band.locator("button:not([disabled])").count();
    expect(primaries, `band ${index} offers more than one primary`).toBeLessThanOrEqual(1);
    // Where there is a primary there is exactly one set-up link beside it (FunnelCtas).
    if (primaries === 1) {
      await expect(band.locator(SET_UP_DOOR)).toHaveCount(1);
    }
  }

  // The hero and the close keep the page's original tag; `product-index` stays registered, unused.
  const tags = await main
    .locator('input[name="source"]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("value")).sort());
  expect(tags).toEqual(["product", "product"]);
});

test("an unknown feature page answers 404, and every listed one answers 200", async ({ page }) => {
  // The feature pages are a closed list, refused at the edge; a slug in the wrong case is not a page.
  for (const path of ["/product/kiosk", "/product/Waivers"]) {
    const cold = await page.request.get(path);
    expect(cold.status(), `${path} (cold hit)`).toBe(404);
    expect(cold.headers()["cache-control"], path).toContain("no-store");
    const warm = await page.request.get(path);
    expect(warm.status(), `${path} (second hit)`).toBe(404);
  }

  for (const slug of FEATURE_PAGE_SLUGS) {
    const path = featurePagePath(slug);
    expect((await page.request.get(path)).status(), path).toBe(200);
  }
});

test("a feature page lists all of its feature and leads on to the next question", async ({
  page,
}) => {
  await page.goto("/product/waivers");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    diver("marketing.featurePages.waivers.title"),
  );
  await expect(
    page
      .getByRole("navigation", { name: diver("marketing.featureChrome.breadcrumbLabel") })
      .getByRole("link", { name: "Features" }),
  ).toHaveAttribute("href", "/product");

  const breadcrumb = page
    .getByRole("navigation", { name: diver("marketing.featureChrome.breadcrumbLabel") })
    .getByRole("link", { name: "Features" });
  expect((await breadcrumb.boundingBox())?.height).toBeGreaterThanOrEqual(44);

  // The first door says where the demo opens; pricing stays with the checklist.
  const hero = page.getByRole("main").locator("section").first();
  await expect(hero).toContainText(waiversDemoNoteCopy);
  await expect(hero).not.toContainText(offerHeroLine);

  // The checklist is the page's whole group from the capability index, not a selection.
  const included = page
    .getByRole("main")
    .locator("section")
    .filter({
      has: page.getByRole("heading", { name: diver("marketing.featureChrome.includedTitle") }),
    });
  await expect(included.getByRole("list")).toHaveCount(1);
  await expect(included.getByRole("listitem")).toHaveCount(capabilityGroup("waivers").items.length);
  await expect(included).toContainText(
    diverTranslator("en-US")("marketing.featureChrome.includedPrice"),
  );
  await expect(
    included.getByRole("link", {
      name: diverTranslator("en-US")("marketing.featureChrome.pricingLink"),
    }),
  ).toHaveAttribute("href", "/pricing");
  await expect(included.locator('a[href="/pricing#export"]')).toHaveCount(0);

  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: diver("marketing.featureChrome.faqTitle") }),
  ).toBeVisible();
  await expect(main.getByText(diver("marketing.featurePages.waivers.faq2Q"))).toBeVisible();

  await main.getByRole("link", { name: /^Certification checks/ }).click();
  await expect(page).toHaveURL(/\/product\/certifications$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    diverTranslator("en-US")("marketing.featurePages.certifications.title"),
  );
});

test("a feature page's demo door opens the demo on the screen the page is about", async ({
  page,
}) => {
  // The rental gear page's hero door lands on the demo's own gear register, as its owner.
  await page.goto("/product/rental-gear");
  await page
    .getByRole("main")
    .locator("section")
    .first()
    .getByRole("button", { name: diver("marketing.common.tryDemo") })
    .click();

  await expect(page).toHaveURL(/\/shop\/[^/]+\/gear$/);
  await expect(page.getByText(diver("demo.shopLabel"))).toBeVisible();
});

test("the online booking page opens the demo as a diver, on a schedule with departures", async ({
  page,
}) => {
  // The diver preview: a diver has no staff page, so the door opens the public schedule of the shop it
  // just minted.
  await page.goto("/product/online-booking");
  await page
    .getByRole("main")
    .locator("section")
    .first()
    .getByRole("button", { name: diver("marketing.common.tryDemo") })
    .click();

  await expect(page).toHaveURL(/\/s\/[^/?#]+$/);
  // Departures on it: the heading also renders over the empty state.
  await expect(
    page
      .getByRole("list", { name: diver("schedule.tripListLabel") })
      .getByRole("listitem")
      .first(),
  ).toBeVisible();
  // The diver-facing schedule, not a staff console — no sign-in chrome.
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
});
