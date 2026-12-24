// The switching hub and its guides, as a shop leaving another system reads them.

import { diverTranslator } from "../src/i18n/messages";
import { SWITCH_EMAIL } from "../src/lib/platform/platform-mail";
import { expect, test } from "./fixtures";

const diver = diverTranslator("en-US");

const moveIntroCopy = diverTranslator("en-US")("switching.common.moveIntro");

/**
 * Every public "Get set up" door: the set-up request form, tagged with its page (ADR
 * 20261007-setup-request-form). There is no self-serve sign-up for a marketing page to link to.
 */
const SET_UP_HREF = /^\/get-set-up\?from=[a-z0-9-]+$/;

/**
 * **The public dynamic route outside `/s/**` answers a real 404** (ADR
 * 20260912-the-public-namespace-refuses-at-the-edge): a status, because the not-found heading also
 * renders under a soft 200. Twice, because an unregistered slug could answer 200 cold and 404 warm.
 * The 200s prove the edge does not refuse everything; the spreadsheet guide is a page whose slug is
 * deliberately not in `MIGRATION_GUIDE_SLUGS`.
 */
test("an unknown incumbent answers 404, not 200 with the not-found page", async ({ page }) => {
  for (const path of [
    // An incumbent with no guide.
    "/switching/checkfront",
  ]) {
    const cold = await page.request.get(path);
    expect(cold.status(), `${path} (cold hit)`).toBe(404);
    // A negative answer must never be cached for a URL that later becomes real.
    expect(cold.headers()["cache-control"], path).toContain("no-store");
    // The same path again, resolved: not a retry, both hits must answer 404.
    const warm = await page.request.get(path);
    expect(warm.status(), `${path} (second hit)`).toBe(404);
    expect(warm.headers()["cache-control"], path).toContain("no-store");
  }

  for (const path of ["/switching/eve", "/switching/spreadsheet"]) {
    expect((await page.request.get(path)).status(), path).toBe(200);
  }
});

test("help arrives before the homework on a switching guide", async ({ page }) => {
  // The concierge arrives early on the switching pages; this test pins which screen a reader meets it on.
  await page.goto("/switching/eve");

  // The lede leads with the page's wedge; "Shops report" may not sharpen past its citation.
  const eveMain = page.getByRole("main");
  const proof = page.locator("#dive-day");
  await expect(
    proof.getByRole("heading", { name: diverTranslator("en-US")("switching.common.proof.title") }),
  ).toBeVisible();
  const proofBox = await proof.boundingBox();
  const exportBox = await page.locator("#export").boundingBox();
  expect(proofBox?.y ?? Infinity).toBeLessThan(exportBox?.y ?? 0);
  await expect(proof.locator('input[name="landing"]')).toHaveValue("today");

  // The move rail's opening line carries the alternative to running it yourself.
  const moveTitle = page.getByRole("heading", { name: diver("switching.common.moveTitle") });
  await expect(moveTitle).toBeVisible();
  const moveIntro = eveMain.getByText(/rather hand it off/);
  await expect(moveIntro).toBeVisible();
  await expect(moveIntro).toContainText(moveIntroCopy);

  // Above the full offer, not replacing it: `SwitchingConcierge` stays on every switching page.
  const conciergeHeading = page.getByRole("heading", {
    name: diverTranslator("en-US")("switching.concierge.title"),
  });
  await expect(conciergeHeading).toBeVisible();
  const introBox = await moveIntro.boundingBox();
  const conciergeBox = await conciergeHeading.boundingBox();
  expect(introBox?.y ?? 0).toBeLessThan(conciergeBox?.y ?? 0);

  // The fifth cutover step reads first; the rail renders `steps` in array order.
  const cutoverPhase = page
    .locator("li")
    .filter({
      has: page.getByRole("heading", {
        name: diverTranslator("en-US")("marketing.guides.shared.cutover.heading"),
      }),
    })
    .first();
  const cutoverSteps = await cutoverPhase.getByRole("heading", { level: 4 }).allInnerTexts();
  expect(cutoverSteps).toHaveLength(5);
  expect(cutoverSteps[0]).toBe("Let the crew walk their screens first");
  await expect(cutoverPhase.getByText(/the same roles your dock does/)).toBeVisible();

  // One destination-only pricing link, scoped to main: the nav and footer have their own.
  const priceLabel = diverTranslator("en-US")("switching.common.seePricing");
  for (const slug of ["eve", "diveshop360", "smartwaiver"]) {
    if (slug !== "eve") await page.goto(`/switching/${slug}`);
    const main = page.getByRole("main");
    const pricing = main.locator('a[href^="/pricing"]');
    await expect(pricing, slug).toHaveCount(1);
    await expect(pricing).toHaveAttribute("href", "/pricing");
    await expect(pricing).toHaveText(priceLabel);
    await expect(main.getByRole("link", { name: priceLabel })).toBeVisible();
  }

  await page.goto("/switching/diveshop360");
  await expect(
    page.getByText(diverTranslator("en-US")("marketing.guides.diveshop360.context.item1")),
  ).toBeVisible();

  // The spreadsheet guide has no cutover rail, so the parallel-run note lives on its import phase.
  await page.goto("/switching/spreadsheet");
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("marketing.guides.shared.cutover.heading"),
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: diver("marketing.guides.shared.cutover.crewFirst.title") }),
  ).toHaveCount(0);
  const importPhase = page
    .locator("li")
    .filter({ has: page.getByRole("heading", { name: diver("switching.common.bringFileTitle") }) })
    .first();
  await expect(importPhase.getByText(/Keep the sheet going as long as you like/)).toBeVisible();
  await expect(importPhase.getByText(/matches divers by email/)).toBeVisible();

  // The sheet is described by what it does, never judged; the retired sentence is pinned out by name.
  const sheetMain = page.getByRole("main");
  await expect(
    sheetMain.getByText(diverTranslator("en-US")("switching.spreadsheet.wedgeIntro1")),
  ).toBeVisible();
  await expect(sheetMain.getByText(/bad teammate/)).toHaveCount(0);
});

test("the hub's Not listed here row opens an email to the switch mailbox", async ({ page }) => {
  await page.goto("/switching");
  await expect(
    page.getByRole("link", { name: diverTranslator("en-US")("switching.hub.dontSeeSystem") }),
  ).toHaveAttribute("href", `mailto:${SWITCH_EMAIL}`);
});

test("the alongside guide is listed on the hub and says what DiveDay does not connect to", async ({
  page,
}) => {
  await page.goto("/switching");
  await expect(
    page.getByRole("link", { name: diverTranslator("en-US")("switching.hub.alongsideTitle") }),
  ).toHaveAttribute("href", "/switching/alongside");
  await page.goto("/switching/alongside");
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.alongside.title") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: diverTranslator("en-US")("switching.alongside.tools.agency.title"),
    }),
  ).toBeVisible();
});

test("the spreadsheet guide brings a no-system shop across for free", async ({ page }) => {
  // Reachable from the hub — the largest under-served pool gets a front door.
  await page.goto("/switching");
  await page.getByRole("link", { name: /Coming from a spreadsheet/ }).click();
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.spreadsheet.title") }),
  ).toBeVisible();

  // Reframed for a shop with no vendor to leave: its own sheet, the shared scope table, the importer.
  await expect(
    page.getByRole("heading", { name: diver("switching.spreadsheet.columnsTitle") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("switching.common.scopeTableTitle") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("switching.common.bringFileTitle") }),
  ).toBeVisible();
  // The direct-to-import CTA is for a signed-in owner (see import.spec.ts).
  await expect(
    page.getByRole("link", { name: diver("switching.common.openImportCta") }),
  ).toBeHidden();

  // The starter template downloads a real CSV (not a dead link).
  const templateHref = await page
    .getByRole("link", { name: /Download the starter template/ })
    .getAttribute("href");
  expect(templateHref).toBe("/diveday-diver-import-template.csv");
  const template = await page.request.get(templateHref ?? "");
  expect(template.ok()).toBeTruthy();
  const templateBody = await template.text();
  // Nitrox needs its card-number column, or a "yes" flag lands nothing.
  expect(templateBody).toContain("certification_number");
  expect(templateBody).toContain("nitrox_certification_number");
  expect(templateBody).toContain("dive_insurance");
  expect(templateBody).toContain("specialty");
  // A few clearly fake example rows, so a shop owner sees a filled-in row's shape.
  const templateRows = templateBody.trim().split("\n");
  expect(templateRows.length).toBeGreaterThan(1);
  expect(templateBody).toContain("@example.com");

  await page.locator("#import-reference summary").click();
  await expect(
    page
      .locator("#import-reference")
      .getByText(diver("marketing.guides.shared.scopeTable.signedWaivers.what"), { exact: true }),
  ).toBeVisible();

  // The concierge offer hands off to the set-up form, tagged as its door.
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.concierge.title") }),
  ).toBeVisible();
  await expect(
    page.locator('a[href="/get-set-up?from=switching-spreadsheet-concierge"]'),
  ).toHaveText(diver("marketing.common.getSetUp"));

  // Four demo doors, the first in the hero; the nav's is the fourth.
  await expect(page.getByRole("button", { name: diver("marketing.common.tryDemo") })).toHaveCount(
    4,
  );
  const spreadsheetHero = page.getByRole("main").locator("section").first();
  await expect(
    spreadsheetHero.getByRole("button", { name: diver("marketing.common.tryDemo") }),
  ).toBeEnabled();
  await expect(
    spreadsheetHero.getByRole("link", { name: diver("marketing.common.getSetUp") }),
  ).toHaveAttribute("href", SET_UP_HREF);
});

test("the switching hub shows the import preview rather than describing it", async ({ page }) => {
  // The mockup mirrors the wizard's preview step: the unrecognized columns and the skipped row are
  // what make "exactly what comes across" credible.
  await page.goto("/switching");
  await expect(
    page.getByRole("heading", {
      name: diver("switching.hub.previewTitle"),
    }),
  ).toBeVisible();
  const preview = page.getByRole("img", { name: /import preview/i });
  await expect(preview).toBeVisible();
  await expect(preview.getByText(/Not recognized, so ignored/)).toBeVisible();
  // `exact`, so case-sensitive: the mockup also carries a "Skipped" stat tile.
  await expect(preview.getByText("skipped", { exact: true })).toBeVisible();
});

test("a signed-out visitor reaches the demo from the top of a switching guide", async ({
  page,
}) => {
  // The hero CTA opens the working shop in one click: no session, no export, no form.
  await page.goto("/switching/eve");
  await page
    .getByRole("main")
    .locator("section")
    .first()
    .getByRole("button", { name: diver("marketing.common.tryDemo") })
    .click();

  await expect(page).toHaveURL(/\/shop\//);
  await expect(page.getByText(diver("demo.shopLabel"))).toBeVisible();
});

test("guide contents reveal the complete spreadsheet reference on the same page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/switching/spreadsheet");
  const reference = page.locator("details#columns");
  await expect(reference).not.toHaveAttribute("open");
  await page
    .getByRole("navigation", { name: diver("switching.common.contents") })
    .getByRole("link", { name: diver("switching.common.fieldReference") })
    .click();
  await expect(page).toHaveURL(/\/switching\/spreadsheet#columns$/);
  await expect(reference).toHaveAttribute("open", "");
  await expect(
    reference.getByRole("heading", { name: diver("switching.common.fieldGroups.identity") }),
  ).toBeVisible();
  await reference.locator("summary").click();
  await expect(reference).not.toHaveAttribute("open");
  await page
    .getByRole("navigation", { name: diver("switching.common.contents") })
    .getByRole("link", { name: diver("switching.common.fieldReference") })
    .click();
  await expect(reference).toHaveAttribute("open", "");
  await expect(
    reference.getByRole("heading", { name: diver("switching.common.fieldGroups.identity") }),
  ).toBeInViewport();
});
