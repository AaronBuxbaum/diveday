import { e2eBuildEnv } from "../scripts/e2e-build-env.mjs";
import { heroPriceLine } from "../src/app/_components/hero-price-line";
import { offerFigure } from "../src/app/(marketing)/pricing/faq";
import { planCopyParams } from "../src/features/money/billing";
import { pricingConfig } from "../src/features/money/pricing-flags";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { configuredPricing, termsFor } from "../src/lib/money/billing/pricing-plans";
import { SWITCH_EMAIL } from "../src/lib/platform/platform-mail";
import { FEATURE_PAGE_SLUGS, featurePagePath } from "../src/lib/public-site/feature-pages";
import { capabilityGroup, productCapabilityIndex } from "../src/lib/public-site/marketing";
import { MIGRATION_GUIDES } from "../src/lib/public-site/migration-guides";
import { expect, test } from "./fixtures";

import { mintOnboardFormPath } from "./setup-link";

declare global {
  interface Window {
    __englishBodyEverSeen?: string[];
  }
}

const demoNoteCopy = diverTranslator("en-US")("marketing.common.demoNote");
const lockNoteCopy = diverTranslator("en-US")("marketing.pricing.lockNote");
const waiversDemoNoteCopy = diverTranslator("en-US")("marketing.featureChrome.demoNote", {
  place: diverTranslator("en-US")("marketing.featurePages.waivers.demoPlace"),
});
const moveIntroCopy = diverTranslator("en-US")("switching.common.moveIntro");
const privacyTitleCopy = diverTranslator("en-US")("marketing.privacy.title");

const whatCopy = staffTranslator("en-US")("settings.import.scopeTable.specialtyCards.what");

/** The offer the e2e build serves (`PRICING_*` in `e2eBuildEnv`). */
const offerConfig = pricingConfig(e2eBuildEnv());
const offer = configuredPricing(offerConfig);
/** That offer as the copy's figures. */
const offerParams = planCopyParams(offer, "en-US");
/** The price line a hero renders under its doors for that offer. */
const offerHeroLine = heroPriceLine(diverTranslator("en-US"), offer, "en-US");

/**
 * Every public "Get set up" door: the set-up request form, tagged with its page (ADR
 * 20261007-setup-request-form). There is no self-serve sign-up for a marketing page to link to.
 */
const SET_UP_HREF = /^\/get-set-up\?from=[a-z0-9-]+$/;
/** The same door as a CSS selector, for counting them in a band. */
const SET_UP_DOOR = 'a[href^="/get-set-up?from="]';

// What happens after "Get set up" is said once, at the close, and it promises a person, never a
// response time (docs/product/marketing.md, the claims policy).
test("the close says who reads a set-up request, once per page", async ({ page }) => {
  const note = diverTranslator("en-US")("marketing.common.closingSupport", {
    email: "support@dive.day",
  });
  for (const path of ["/", "/pricing", "/about", "/product/online-booking"]) {
    await page.goto(path);
    const main = page.getByRole("main");
    await expect(main.getByText(note, { exact: true }), path).toHaveCount(1);
    await expect(main.getByText(note, { exact: true }), path).toBeVisible();
  }
});

test("the homepage hero offers one demo door without a price sentence", async ({ page }) => {
  await page.goto("/");

  // One site-wide name for the demo CTA; `.first()` is the hero, and the close repeats the label.
  await expect(page.getByRole("button", { name: "Try the live demo" }).first()).toBeVisible();
  // The click's cost is scoped to the demo: it must not promise "no sign-up" for the set-up link.
  await expect(page.getByText(demoNoteCopy).first()).toBeVisible();
  // Exactly three demo buttons: nav, hero and close.
  await expect(page.getByRole("button", { name: "Try the live demo" })).toHaveCount(3);
  // The old label is gone site-wide: one action wearing two names is what the single-label rule stops.
  await expect(page.getByRole("button", { name: "Try the staff app" })).toHaveCount(0);

  // Hero decision density: one primary action, at most one secondary. The chat's controls only
  // operate the sample.
  const heroSection = page.getByRole("main").locator("section").first();
  await expect(heroSection.locator("button:not([disabled]):not([data-try-tap])")).toHaveCount(1);
  // The shop's budget is counted without the one line for a diver: pinned to exactly one link, so it
  // cannot grow into a second budget. It waits behind HOME_DIVER_DOOR until a shop is listed.
  const diverDoor = heroSection.getByRole("link", { name: "Find your booking", exact: true });
  await expect(diverDoor).toHaveCount(0);
  const shopLinks = heroSection.getByRole("link").filter({ hasNotText: "Find your booking" });
  await expect(shopLinks).toHaveCount(1);
  await expect(shopLinks).toHaveAttribute("href", "/get-set-up?from=home-hero");

  await expect(heroSection.getByText(offerHeroLine, { exact: true })).toHaveCount(0);
});

test("the crew's group chat plays to nine of nine ready, and the visitor can send the nudge", async ({
  page,
}) => {
  const t = diverTranslator("en-US");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // The chat is about half a minute of typing; the page's clock is run by hand so the test waits for none of it.
  await page.clock.install();
  await page.goto("/");
  const chat = page.getByRole("figure", { name: t("marketing.home.chat.region") });
  const frame = chat.locator("[data-chat-frame]");
  const ready = (count: number) =>
    chat.getByText(t("marketing.home.chat.card.ready", { ready: count }), { exact: true });
  await expect(frame).toHaveAttribute("data-chat-frame", "0");
  await expect(chat.getByText(t("marketing.home.chat.lines.1"), { exact: true })).toBeVisible();
  await expect(ready(8)).toHaveCount(0);

  // Each moment says how long it lasts, so the clock is stepped by exactly that and never by a guess.
  const step = async () => {
    const at = Number(await frame.getAttribute("data-chat-frame"));
    await page.clock.runFor(Number(await frame.getAttribute("data-chat-ms")));
    await expect(frame).toHaveAttribute("data-chat-frame", String(at + 1));
  };

  // The nudge is the visitor's to send. Each line takes its own number of moments, so the clock steps
  // until the list is up rather than counting them.
  const nudge = chat.getByRole("button", { name: t("marketing.home.chat.card.nudge") });
  while (!(await ready(8).isVisible())) await step();
  await expect(ready(8)).toBeVisible();
  await nudge.click();
  await expect(chat.getByText(t("marketing.home.chat.card.sent"), { exact: true })).toBeVisible();
  await step();
  await expect(ready(9)).toBeVisible();
  await expect(chat.getByText(t("marketing.home.chat.card.signed"), { exact: true })).toBeVisible();

  // It ends on the crew's last line, and can be played again from the first.
  while ((await frame.getAttribute("data-chat-end")) === null) await step();
  await expect(chat.getByText(t("marketing.home.chat.lines.20"), { exact: true })).toBeVisible();
  await chat.getByRole("button", { name: t("marketing.home.chat.replay") }).click();
  await expect(frame).toHaveAttribute("data-chat-frame", "0");
  await expect(ready(9)).toHaveCount(0);
});

test("a reader who asked for reduced motion is sent the finished chat", async ({ page }) => {
  const t = diverTranslator("en-US");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const chat = page.getByRole("figure", { name: t("marketing.home.chat.region") });
  await expect(chat.locator("[data-chat-end]")).toBeVisible();
  await expect(
    chat.getByText(t("marketing.home.chat.card.ready", { ready: 9 }), { exact: true }),
  ).toBeVisible();
  await expect(chat.getByRole("button", { name: t("marketing.home.chat.card.nudge") })).toHaveCount(
    0,
  );
});

test("the homepage offers a way to ask before the footer", async ({ page }) => {
  await page.goto("/");

  // A hesitant buyer gets a visible human path in the close's one line.
  await expect(
    page.getByRole("main").getByRole("link", { name: "support@dive.day" }),
  ).toHaveAttribute("href", "mailto:support@dive.day");
});

// Before the player has run the walkthrough is the list it wraps: every step, each with its one screen.
test.describe("before the player has run", () => {
  // The page's chunks never load, so React never hydrates the player: the list a reader gets without script.
  test.beforeEach(async ({ page }) => {
    await page.route("**/_next/static/**/*.js", (route) => route.abort());
  });

  test("the homepage follows one booking to the boat and home, a feature page per step", async ({
    page,
  }) => {
    await page.goto("/");

    const main = page.getByRole("main");
    const stepsBand = main.locator("section").filter({
      has: page.getByRole("heading", {
        level: 2,
        name: diverTranslator("en-US")("marketing.home.stepsTitle"),
      }),
    });
    const whyBand = stepsBand.locator("xpath=following::section").filter({
      has: page.getByRole("heading", {
        level: 2,
        name: diverTranslator("en-US")("marketing.home.whyEyebrow"),
      }),
    });
    // The practical dive day welcomes the reader before the compact origin story.
    await expect(whyBand.getByText(/Tom and Eileen Lonergan/)).toBeVisible();
    await expect(whyBand.getByRole("link", { name: /Why DiveDay exists/ })).toHaveAttribute(
      "href",
      "/about",
    );
    await expect(
      stepsBand.getByRole("heading", {
        level: 2,
        name: diverTranslator("en-US")("marketing.home.stepsTitle"),
      }),
    ).toBeVisible();
    // Each step's own name, from the copy column that is every row's first child (the alternation is
    // `order`, not DOM order). The screens draw headings of their own, which a heading query still finds.
    await expect(stepsBand.locator("ol > li > div:first-child h3")).toHaveText([
      ...(
        [
          "browse",
          "pay",
          "money",
          "onboard",
          "unsigned",
          "sign",
          "check",
          "card",
          "desk",
          "aboard",
          "recap",
          "review",
        ] as const
      ).map((id) => diverTranslator("en-US")(`marketing.home.steps.${id}.title`)),
    ]);
    // Each screen is named for a screen reader by a label the caller resolves from the bundle.
    const list = stepsBand.locator("ol[data-walk-list]");
    await expect(list).not.toHaveAttribute("data-walk", "");
    await expect(list.getByRole("img")).toHaveCount(5);
    await expect(stepsBand.locator("[data-marketing-illustration]")).toHaveCount(0);
    await expect(
      stepsBand.getByRole("img", {
        name: diverTranslator("en-US")("marketing.home.steps.recap.mockupLabel"),
      }),
    ).toBeVisible();
    // The desk screen before the roll-call step is drawn for the walkthrough and waits for it.
    await expect(
      stepsBand.getByRole("img", {
        name: diverTranslator("en-US")("marketing.home.steps.aboard.boatLabel"),
      }),
    ).toBeVisible();
    await expect(
      stepsBand.getByRole("img", {
        name: diverTranslator("en-US")("marketing.home.steps.desk.mockupLabel"),
      }),
    ).toHaveCount(0);
    await expect(stepsBand.getByRole("img", { name: /dive site briefing/i })).toHaveCount(0);
    await expect(
      stepsBand.getByText(diverTranslator("en-US")("marketing.home.steps.aboard.note")),
    ).toBeVisible();

    // Each step ends in its feature page, in the booking's order, and none is a door into the demo: the
    // feature page opens the demo on that very screen.
    const stepPages = await stepsBand
      .getByRole("link")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
    expect(stepPages).toEqual(
      (["payments", "waivers", "certifications", "boat-manifest", "recap"] as const).map((slug) =>
        featurePagePath(slug),
      ),
    );
    await expect(list.locator("button:not([disabled])")).toHaveCount(0);
    await expect(list.locator('input[name="source"]')).toHaveCount(0);
  });
});

// The player: one step at a time, Priya from booking to counted back aboard, and a door per role.
test("the homepage walkthrough follows one diver, by hand and by itself", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const t = diverTranslator("en-US");
  const walk = page.getByRole("group", { name: t("marketing.home.walk.label") });
  await expect(walk.locator("ol[data-walk-list]")).toHaveAttribute("data-walk", "");

  // Reduced motion: it waits on the first beat, paused.
  await expect(
    walk.getByRole("heading", { name: t("marketing.home.steps.browse.title") }),
  ).toBeVisible();
  await expect(walk.getByRole("button", { name: t("marketing.home.walk.play") })).toBeVisible();
  await expect(walk.getByRole("img")).toHaveCount(1);

  // Each beat names the diver's state; the arrow keys walk the story.
  const beats = [
    "pay",
    "money",
    "onboard",
    "unsigned",
    "sign",
    "check",
    "card",
    "desk",
    "aboard",
    "recap",
    "review",
  ] as const;
  for (const beat of beats) {
    await walk.getByRole("button", { name: t("marketing.home.walk.next") }).press("ArrowRight");
    await expect(
      walk.getByRole("heading", { name: t(`marketing.home.steps.${beat}.title`) }),
    ).toBeVisible();
    await expect(walk.getByRole("img")).toHaveCount(1);
  }
  await expect(
    walk.getByRole("img", { name: t("marketing.home.steps.review.mockupLabel") }),
  ).toBeVisible();

  // Every segment of the bar is a door to its step.
  await walk
    .getByRole("button", { name: t("marketing.home.walk.goTo", { n: 4 }), exact: true })
    .click();
  await expect(
    walk.getByRole("heading", { name: t("marketing.home.steps.onboard.title") }),
  ).toBeVisible();
  await walk
    .getByRole("button", { name: t("marketing.home.walk.goTo", { n: 1 }), exact: true })
    .click();
  await expect(
    walk.getByRole("heading", { name: t("marketing.home.steps.browse.title") }),
  ).toBeVisible();
});

test("the walkthrough's bar fills as the clock, and holding the screen freezes it", async ({
  page,
}) => {
  await page.goto("/");
  const t = diverTranslator("en-US");
  const walk = page.getByRole("group", { name: t("marketing.home.walk.label") });
  // Scroll once the walk has taken over: the page shortens under the reader when it does.
  await expect(walk.locator("ol[data-walk-list]")).toHaveAttribute("data-walk", "");
  await walk.scrollIntoViewIfNeeded();
  // The first card holds its page for FIRST_CARD_HOLD_MS before its bar moves; the second starts at
  // once, so a test that waits on the fill opens that one rather than racing the hold.
  await walk
    .getByRole("button", { name: t("marketing.home.walk.goTo", { n: 2 }), exact: true })
    .click();
  const fill = walk.locator("[data-walk-controls] ~ div > button > span > span").last();
  const filled = async () =>
    Number.parseFloat(
      (
        await fill.evaluate((el) => {
          if (!(el instanceof HTMLElement)) throw new Error("not an HTML element");
          return el.style.transform;
        })
      ).slice(7),
    );
  await expect.poll(filled).toBeGreaterThan(0);
  const box = await walk.locator("[data-walk-frame]:visible").first().boundingBox();
  if (!box) throw new Error("no screen to hold");
  await page.mouse.move(box.x + box.width / 2, box.y + 40);
  await page.mouse.down();
  const frozen = await filled();
  // diveday:allow-e2e-hygiene sleep: proving that nothing moves needs a real interval to pass
  await page.waitForTimeout(1000);
  expect(await filled()).toBe(frozen);
  await page.mouse.up();
  await expect.poll(filled).toBeGreaterThan(frozen);
});

test("the walkthrough's three doors open the demo as the desk, the boat and the diver", async ({
  page,
}) => {
  await page.goto("/");
  const doors = page
    .getByRole("main")
    .locator("form:has(input[name='source'][value^='home-walk-'])");
  await expect(doors).toHaveCount(3);
  expect(
    await doors.locator("input[name='role']").evaluateAll((inputs) =>
      inputs.map((input) => {
        if (!(input instanceof HTMLInputElement)) throw new Error("not an input");
        return input.value;
      }),
    ),
  ).toEqual(["divemaster", "captain", "diver"]);
});

test("the homepage leads to every feature page through the Product catalogue", async ({ page }) => {
  await page.goto("/");
  // A click before the menu button draws data-hydrated is lost to the hydration pass.
  await expect(page.locator('button[aria-expanded][data-hydrated="true"]').first()).toBeAttached();
  const catalogue = page.getByRole("main").getByRole("link", {
    name: `${diverTranslator("en-US")("marketing.home.featuresLink")} →`,
    exact: true,
  });
  await expect(catalogue).toHaveAttribute("href", "/product#full-list");
  await catalogue.click();
  await expect(page).toHaveURL(/\/product#full-list$/);

  // The complete catalogue lives on Product; the homepage's quiet door lands on it.
  const directory = page.locator("#full-list");
  await expect(directory.getByRole("heading", { level: 2 })).toHaveText([
    "Before the dive day",
    "On the day",
    "Across the season",
    diverTranslator("en-US")("marketing.product.runningTheShop"),
  ]);
  const listed = await directory
    .locator('a[href^="/product/"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(listed).toEqual(FEATURE_PAGE_SLUGS.map((slug) => featurePagePath(slug)));

  await directory.getByRole("link", { name: /^Rental gear/ }).click();
  await expect(page).toHaveURL(/\/product\/rental-gear$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("the homepage answers mid-season where it disqualifies", async ({ page }) => {
  await page.goto("/");

  // Mid-season is answered in the column that raises it: the move rail lives on a switching guide this
  // reader may never open.
  const arrivingColumn = page
    .locator("section")
    .filter({
      has: page.getByRole("heading", {
        name: diverTranslator("en-US")("marketing.home.exportTitle"),
      }),
    })
    .filter({ has: page.getByRole("link", { name: "Your spreadsheet, column by column →" }) })
    .last();
  const midSeason = arrivingColumn.getByText(
    diverTranslator("en-US")("marketing.guides.shared.cutover.midSeason"),
  );
  await expect(midSeason).toBeVisible();
  await expect(midSeason).toContainText("sample export and one trip");
});

test("public marketing pages lead to the product and pricing details", async ({ page }) => {
  await page.goto("/");

  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Every diver booked, signed, checked, and accounted for",
    }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Product" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Pricing" }).first()).toBeVisible();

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

  await page.getByRole("link", { name: "Product" }).first().click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "From the first booking to the roll call after the last dive",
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
  await expect(page.getByRole("button", { name: "Try the live demo" })).toHaveCount(3);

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

  await page.getByRole("link", { name: "Pricing" }).first().click();
  const pricingHero = page.getByRole("main").locator("section").first();
  await expect(
    pricingHero.getByRole("heading", {
      level: 1,
      name: diverTranslator("en-US")("marketing.pricing.heroTitle"),
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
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
    page.getByRole("heading", { name: "Do I pay more as my crew grows?" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "What do I have to do to get set up?" }),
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
  await expect(page.getByRole("button", { name: "Try the live demo" })).toHaveCount(3);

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
  await expect(priceHeroDoors.first()).toHaveText("Try the live demo");
  await expect(priceHeroDoors.nth(1)).toHaveText("Get set up");
  // The price note is a sentence, not a third door: it states the fact rather than linking it.
  await expect(priceNote.locator("a, button")).toHaveCount(0);

  // The page closes on the number it opened with, at a door tagged apart from the hero's.
  await expect(
    page.getByRole("heading", {
      name: "Every feature and every staff login are in the price",
    }),
  ).toBeVisible();
  const pricingMain = page.getByRole("main");
  // Visible, not merely present: `toHaveCount` passes on a `display:none` anchor.
  await expect(pricingMain.getByRole("link", { name: "Get set up" }).last()).toBeVisible();
  await expect(pricingMain.locator(SET_UP_DOOR)).toHaveCount(2);
  // The demo is offered at the close too, tagged for that position.
  const closingBand = pricingMain.locator("section").last();
  await expect(closingBand.getByRole("button", { name: "Try the live demo" })).toBeEnabled();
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
  const tags = await main.locator('input[name="source"]').evaluateAll((nodes) =>
    nodes
      .map((node) => {
        if (!(node instanceof HTMLInputElement)) throw new Error("not an input");
        return node.value;
      })
      .sort(),
  );
  expect(tags).toEqual(["product", "product"]);
});

test("a visitor who wants a shop is sent to a person, not a sign-up form", async ({ page }) => {
  // Every shop is set up by hand (ADR 20260925-shops-are-set-up-by-hand): pricing's second door is the
  // tagged set-up request form.
  await page.goto("/pricing");
  await expect(
    page.getByRole("main").getByRole("link", { name: "Get set up" }).first(),
  ).toHaveAttribute("href", "/get-set-up?from=pricing");

  // A bookmarked old address goes to the same request form, without forwarding an untrusted source.
  await page.goto("/onboard?from=pricing");
  await expect(page).toHaveURL(/\/get-set-up\?from=onboard-closed$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    diverTranslator("en-US")("marketing.setUp.title"),
  );
  await expect(page.locator('input[name="ownerPassword"]')).toHaveCount(0);
  const mainForms = page.getByRole("main").locator("form");
  await expect(mainForms).toHaveCount(1);
  await expect(mainForms.locator('input[name="source"]')).toHaveValue("onboard-closed");
  await expect(
    page.getByRole("main").getByRole("button", {
      name: diverTranslator("en-US")("marketing.setUp.submit"),
      exact: true,
    }),
  ).toBeVisible();
  // An invalid setup key takes the same path and never enters the destination URL.
  await page.goto("/onboard?setup=not-the-key-not-the-key-not-the-key");
  await expect(page).toHaveURL(/\/get-set-up\?from=onboard-closed$/);
  await expect(page.getByLabel("Shop name")).toBeVisible();
  await expect(page.locator('input[name="ownerPassword"]')).toHaveCount(0);
});

test("the setup link opens the form, which answers the hesitation it creates", async ({ page }) => {
  await page.goto(await mintOnboardFormPath(page));
  // The setup link is the owner's own, so the sign-up form carries no funnel tag. Scoped to it: the
  // footer's demo door carries a `source` of its own.
  const signUpForm = page.locator('form:has(input[name="ownerPassword"])');
  await expect(signUpForm).toBeVisible();
  await expect(signUpForm.locator('input[name="source"]')).toHaveCount(0);
  // The footer's demo door stays link weight, so "Create your shop" is the one primary.
  const demoDoor = page.getByRole("main").getByRole("button", { name: "Try the live demo" });
  await expect(demoDoor).toBeVisible();
  await expect(demoDoor).not.toHaveClass(/bg-primary/);
  // Scoped to `main`: the nav carries its own demo door, tagged "nav".
  await expect(
    page
      .getByRole("main")
      .locator('form:has(button:text-is("Try the live demo")) input[name="source"]'),
  ).toHaveValue("onboard-demo");

  // One sentence at the password: what it costs, from the configured offer, with no window to run out.
  await expect(
    page.getByText(diverTranslator("en-US")("account.onboard.priceNote", offerParams), {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText("No card, no setup fee.")).toHaveCount(0);
  await expect(page.getByText("Your records are ready from day one.")).toHaveCount(0);
  await expect(page.getByText("Real support, one email away.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create your shop" })).toBeVisible();
});

test("a page's tag reaches the set-up request form, and an unknown one is bucketed", async ({
  page,
}) => {
  // The tag still reaches the form when the link carries one. Scoped to the page's one form.
  await page.goto("/get-set-up?from=pricing");
  const setUpForm = page.locator('form:has(input[name="shopName"])');
  await expect(setUpForm.locator('input[name="source"]')).toHaveValue("pricing");

  // An unrecognized tag is bucketed rather than echoed into the funnel.
  await page.goto("/get-set-up?from=Not%20A%20Real%20Source");
  await expect(setUpForm.locator('input[name="source"]')).toHaveValue("unknown");
});

test("the about page tells why DiveDay exists, who builds it, and how a shop gets set up", async ({
  page,
}) => {
  await page.goto("/about");

  // The page opens on why DiveDay exists: the Lonergans' story (docs/product/marketing.md, "Biography
  // is a claim like any other"). The eyebrow is the page's `h1` (H-20261006-about-say-whose-voice).
  await expect(page.getByRole("heading", { level: 1, name: "Why DiveDay exists" })).toBeVisible();
  await expect(page.getByText(/Tom and Eileen Lonergan/).first()).toBeVisible();
  // The tie from the story to the product is the company's, in the plural.
  await expect(page.getByText(/That story is why we built DiveDay/)).toBeVisible();

  // Signed by the founder; the name appears once, as that signature. The page states no CV: the old
  // employers and the team's head count are pinned out by value.
  await expect(
    page.getByRole("heading", { name: "Divers who have shipped software to millions of people" }),
  ).toBeVisible();
  const rendered = await page.locator("body").innerText();
  expect(rendered.match(/Aaron/g)).toHaveLength(1);
  // CSS sets the role in capitals, so it is matched without regard to case.
  expect(rendered).toMatch(/Aaron Buxbaum\s+Founder/i);
  // The founder's own band carries his history; the head count stays out.
  expect(rendered).toContain("self-driving cars");
  expect(rendered).not.toMatch(/biotech|two of us/);

  // Each standard is a shipped behavior a visitor can reproduce in the demo.
  await expect(
    page.getByRole("heading", { name: "The one job on a boat that can’t go wrong" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "The roll call runs with no signal" }),
  ).toBeVisible();
  // Records ownership and backup details link to the canonical export terms.
  await expect(page.getByText(/No export fee, no support ticket/)).toHaveCount(0);
  await expect(
    page
      .getByRole("main")
      .getByRole("link", { name: diverTranslator("en-US")("marketing.common.recordsLink") }),
  ).toHaveAttribute("href", "/pricing#export");
  await expect(
    page.getByRole("heading", {
      name: "Gaps in a diver’s record show up at the desk, not on the boat",
    }),
  ).toBeVisible();

  // The export link is its own row, separated from the ownership sentence.
  const exportGap = await page
    .getByRole("link", { name: diverTranslator("en-US")("marketing.common.recordsLink") })
    .evaluate((link) => {
      const description = link.closest("dd")?.firstChild;
      if (!description) throw new Error("Missing records description");
      const range = document.createRange();
      range.selectNodeContents(description);
      return link.getBoundingClientRect().top - range.getBoundingClientRect().bottom;
    });
  expect(exportGap).toBeGreaterThanOrEqual(8);

  // Every band's heading is a statement, never a question (also held in about/copy.test.ts), in the
  // order a reader asks: who, what it is built around, how a shop gets set up.
  const headings = await page.getByRole("heading", { level: 2 }).allInnerTexts();
  expect(headings.length).toBeGreaterThanOrEqual(4);
  for (const heading of headings)
    expect(heading, `a question heads a band: ${heading}`).not.toMatch(/\?/);
  expect(headings.indexOf("Divers who have shipped software to millions of people")).toBeLessThan(
    headings.indexOf("The one job on a boat that can’t go wrong"),
  );
  expect(headings.indexOf("The one job on a boat that can’t go wrong")).toBeLessThan(
    headings.indexOf("We set your shop up with you"),
  );

  // No fabricated proof anywhere on the page a buyer reads for credibility.
  for (const pattern of [/trusted by/i, /\d+\+? (shops|customers|divers) (use|trust)/i]) {
    expect(rendered, `unfounded social proof matching ${pattern}`).not.toMatch(pattern);
  }

  // The first demo door sits under the standards. Scoped to `<main>`: the nav carries its own.
  const aboutMain = page.getByRole("main");
  const standardsBand = aboutMain.locator("section").filter({
    has: page.getByRole("heading", { name: "The one job on a boat that can’t go wrong" }),
  });
  await expect(standardsBand.getByRole("button", { name: "Try the live demo" })).toBeEnabled();
  await expect(standardsBand.locator(SET_UP_DOOR)).toHaveCount(1);

  // The demo's cost note is stated once, at the first door: repeated under every button it reads as
  // insistence.
  await expect(standardsBand.locator("p", { hasText: "No sign-up and no card" })).toHaveCount(1);
  await expect(aboutMain.locator("p", { hasText: "No sign-up and no card" })).toHaveCount(1);

  // Two positions, each tagged for itself, asserted as a list: the page total is what the split stops.
  const aboutTags = await aboutMain.locator('input[name="source"]').evaluateAll((nodes) =>
    nodes.map((node) => {
      if (!(node instanceof HTMLInputElement)) throw new Error("not an input");
      return node.value;
    }),
  );
  expect(aboutTags).toEqual(["about-rules", "about-closing"]);

  // One primary per screen with a second door on the page; every enabled button in `<main>` is a demo
  // submit, and the mockup's controls are `disabled`.
  await expect(aboutMain.locator("button:not([disabled])")).toHaveCount(2);
  const bands = aboutMain.locator("section");
  const bandCount = await bands.count();
  for (let index = 0; index < bandCount; index += 1) {
    const band = bands.nth(index);
    const primaries = await band.locator("button:not([disabled])").count();
    expect(primaries, `band ${index} offers more than one primary`).toBeLessThanOrEqual(1);
    // Where there is a primary there is exactly one set-up link beside it (FunnelCtas).
    if (primaries === 1) {
      await expect(band.locator(SET_UP_DOOR)).toHaveCount(1);
    }
  }

  // Setup, pricing and arrival remain available beside the practical records facts.
  const aboutPriceDoor = aboutMain.getByRole("link", { name: "See pricing" });
  await expect(aboutPriceDoor).toHaveAttribute("href", "/pricing");
  await expect(aboutMain).not.toContainText(offerHeroLine);
  await expect(aboutMain).not.toContainText("If DiveDay ever shuts down");
  await expect(
    aboutMain.getByRole("link", {
      name: diverTranslator("en-US")("marketing.about.switchingLink"),
    }),
  ).toHaveAttribute("href", "/switching?from=about-switching");
  // `has:` is resolved from the outer match, so it takes a page-rooted locator.
  const workBand = aboutMain
    .locator("section")
    .filter({ has: page.getByRole("link", { name: "See pricing" }) });
  await expect(workBand.locator("button:not([disabled])")).toHaveCount(0);
  // Pricing, switching and the two records links; Get set up is the closing
  // band's, not a third copy here.
  await expect(workBand.locator("a")).toHaveCount(3);
  await expect(workBand.locator(SET_UP_DOOR)).toHaveCount(0);
});

for (const locale of ["en-US", "es-ES"] as const) {
  test.describe(`switching on a phone in ${locale}`, () => {
    test.use({ locale, viewport: { width: 390, height: 844 } });
    for (const guide of MIGRATION_GUIDES) {
      test(`${guide.competitor} puts the demo terms and crew workflow before export work`, async ({
        page,
      }) => {
        const t = diverTranslator(locale);
        await page.goto(`/switching/${guide.slug}`);
        const hero = page.locator("main > section").first();
        await expect(
          hero.getByRole("heading", { level: 1, name: t(guide.heroTitle) }),
        ).toBeVisible();
        await expect(hero.getByText(t("marketing.common.demoNote"), { exact: true })).toBeVisible();
        await expect(hero.locator("dl")).toHaveCount(0);
        const proof = page.locator("#dive-day");
        await expect(
          proof.getByRole("img", { name: t("switching.common.proof.label") }),
        ).toBeVisible();
        const proofBox = await proof.boundingBox();
        const exportBox = await page.locator("#export").boundingBox();
        expect(proofBox?.y).toBeLessThan(exportBox?.y ?? 0);
        await expect(hero.locator(SET_UP_DOOR)).toHaveAttribute(
          "href",
          `/get-set-up?from=switching-${guide.slug}`,
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      });
    }
  });
}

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

  await expect(page.getByRole("heading", { name: "Get your data out of EVE" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "What comes across, and what does not" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Bring the file into DiveDay" })).toBeVisible();
  // The return trip, stated: a guide that only walks a shop out of an incumbent sells a one-way door.
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.common.bothWaysTitle") }),
  ).toBeVisible();
  // No shop session, no deep-link CTA, and no second door in its place.
  await expect(page.getByRole("link", { name: "Open Import in your shop" })).toBeHidden();

  // A buyer can act from the hero: the demo form and set-up link sit in the h1's section, the demo
  // tagged for this guide. The deep link above is for an owner and stays hidden here.
  const heroSection = page.getByRole("main").locator("section").first();
  await expect(heroSection.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(heroSection.getByRole("button", { name: "Try the live demo" })).toBeEnabled();
  await expect(heroSection.getByRole("link", { name: "Get set up" })).toHaveAttribute(
    "href",
    SET_UP_HREF,
  );
  // Four doors out, and only four: the nav, the hero, the hinge between the
  // argument and the mechanics, and the close.
  await expect(page.getByRole("button", { name: "Try the live demo" })).toHaveCount(4);
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.common.proof.title") }),
  ).toBeVisible();

  // The scope table is the importer's honesty table: a claimed waiver acceptance, medical clearance
  // included, is trusted and marked imported.
  await page.locator("#import-reference summary").click();
  await expect(
    page
      .locator("#import-reference")
      .getByText("Signed waivers & medical clearance", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Stays behind").first()).toBeVisible();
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

  await expect(page.getByRole("button", { name: "Try the live demo" }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sources" })).toBeVisible();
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
  await expect(page.getByRole("link", { name: "Check the transfer scope" })).toHaveAttribute(
    "href",
    "#scope",
  );
  await expect(page.locator("#scope").getByText("Not in the export described here")).toBeVisible();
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
  await expect(page.getByText("Lightframe", { exact: true })).toBeVisible();
  await expect(
    page.getByText(diverTranslator("en-US")("marketing.guides.fareharbor.website.sitesNote")),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Talk to us about your website" })).toBeVisible();
  // The offer's door and the concierge section's are the same set-up form, tagged as the concierge.
  await expect(
    page.locator('a[href="/get-set-up?from=switching-fareharbor-concierge"]'),
  ).toHaveText(["Get set up", "Get set up"]);
  await expect(page.locator('a[href^="mailto:switch@"]')).toHaveCount(0);
  // It still renders the shared three-part promise and the honesty table.
  await expect(
    page.getByRole("heading", { name: "Get your data out of FareHarbor" }),
  ).toBeVisible();
  await page.locator("#import-reference summary").click();
  await expect(
    page
      .locator("#import-reference")
      .getByText("Signed waivers & medical clearance", { exact: true }),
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
  await expect(page.getByRole("heading", { name: "Get your data out of Rezdy" })).toBeVisible();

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
    .getByRole("navigation", { name: "On this page" })
    .getByRole("link", { name: "What comes across, and what does not" })
    .click();
  await expect(page).toHaveURL(/#scope$/);
  await page.locator("#import-reference summary").click();
  await expect(
    page.locator("#import-reference").getByText("Credit card details", { exact: true }),
  ).toBeVisible();
  await page.locator('a[href="/get-set-up?from=switching-peek-concierge"]').click();
  await expect(page.getByRole("radio", { name: "Peek Pro" })).toBeChecked();

  // An unlisted incumbent has no page; its status is asserted below.
  await page.goto("/switching/checkfront");
  await expect(page.getByRole("heading", { name: "That page isn’t here" })).toBeVisible();
  // `.first()`: the assertion is about the directive, not how many tags the framework emits.
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", "noindex");
});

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
    "Waivers and medical forms come back signed before the diver walks in",
  );
  await expect(
    page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Features" }),
  ).toHaveAttribute("href", "/product");

  const breadcrumb = page
    .getByRole("navigation", { name: "Breadcrumb" })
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
    .filter({ has: page.getByRole("heading", { name: "What’s in it" }) });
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
  await expect(main.getByRole("heading", { name: "Questions shops ask" })).toBeVisible();
  await expect(main.getByText("How do minors sign?")).toBeVisible();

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
    .getByRole("button", { name: "Try the live demo" })
    .click();

  await expect(page).toHaveURL(/\/shop\/[^/]+\/gear$/);
  await expect(page.getByText("Demo shop")).toBeVisible();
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
    .getByRole("button", { name: "Try the live demo" })
    .click();

  await expect(page).toHaveURL(/\/s\/[^/?#]+$/);
  // Departures on it: the heading also renders over the empty state.
  await expect(
    page.getByRole("list", { name: "Upcoming trips" }).getByRole("listitem").first(),
  ).toBeVisible();
  // The diver-facing schedule, not a staff console — no sign-in chrome.
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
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
  const moveTitle = page.getByRole("heading", { name: "How the move works" });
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
    page.getByRole("heading", { name: "Let the crew walk their screens first" }),
  ).toHaveCount(0);
  const importPhase = page
    .locator("li")
    .filter({ has: page.getByRole("heading", { name: "Bring the file into DiveDay" }) })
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

test("the homepage's spreadsheet door survives, tagged, and lands on the columns it promises", async ({
  page,
}) => {
  // Nothing else pins the records band's door to the spreadsheet guide, or the hub link beside it.
  await page.goto("/");

  const spreadsheetDoor = page
    .getByRole("main")
    .getByRole("link", { name: "Your spreadsheet, column by column →" });
  // The whole href: the `?from=` tag makes the door measurable, and `#columns` lands on the column table
  // the words promise (src/lib/reports/funnel.ts, switchingHref).
  await expect(spreadsheetDoor).toHaveAttribute(
    "href",
    "/switching/spreadsheet?from=home-records-arriving#columns",
  );
  // The band's other door, to the hub; neither may lose its tag.
  await expect(
    page.getByRole("main").getByRole("link", {
      name: `${diverTranslator("en-US")("marketing.home.guidesLink")} →`,
      exact: true,
    }),
  ).toHaveAttribute("href", "/switching?from=home-records");

  await spreadsheetDoor.click();
  await expect(page).toHaveURL(/\/switching\/spreadsheet\?from=home-records-arriving#columns$/);
  // Two assertions, in that order, so the failure says which: the streamed body landed, then the
  // anchor took the reader there.
  const columns = page.locator("details#columns");
  await expect(columns).toHaveAttribute("open", "");
  await expect(columns.locator("summary")).toBeVisible();
  // Landed on what the words promised: drop the anchor and this heading is screens below the fold.
  await expect(columns.locator("summary")).toBeInViewport();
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
  await expect(page.getByRole("heading", { name: "The columns it reads" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "What comes across, and what does not" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Bring the file into DiveDay" })).toBeVisible();
  // The direct-to-import CTA is for a signed-in owner (see import.spec.ts).
  await expect(page.getByRole("link", { name: "Open Import in your shop" })).toBeHidden();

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
      .getByText("Signed waivers & medical clearance", { exact: true }),
  ).toBeVisible();

  // The concierge offer hands off to the set-up form, tagged as its door.
  await expect(
    page.getByRole("heading", { name: diverTranslator("en-US")("switching.concierge.title") }),
  ).toBeVisible();
  await expect(
    page.locator('a[href="/get-set-up?from=switching-spreadsheet-concierge"]'),
  ).toHaveText("Get set up");

  // Four demo doors, the first in the hero; the nav's is the fourth.
  await expect(page.getByRole("button", { name: "Try the live demo" })).toHaveCount(4);
  const spreadsheetHero = page.getByRole("main").locator("section").first();
  await expect(spreadsheetHero.getByRole("button", { name: "Try the live demo" })).toBeEnabled();
  await expect(spreadsheetHero.getByRole("link", { name: "Get set up" })).toHaveAttribute(
    "href",
    SET_UP_HREF,
  );
});

test("no marketing page apologizes for the company's size or age", async ({ page }) => {
  // The facts stay and the self-deprecation is pinned out by name: each of these shipped as a sentence
  // someone thought was honest, so a review will not catch the next. These meet en-US only; es-ES is
  // held by `pnpm check:locale`, not this test.
  const apologetics = [
    /small (enough|vendor|team|company)/i,
    /(new|small) vendor/i,
    /on faith/i,
    /never heard of/i,
    /no install base/i,
    /wall of logos/i,
    /the least we can do/i,
    /borrow credibility/i,
  ];
  for (const path of ["/", "/product", "/pricing", "/about", "/switching"]) {
    await page.goto(path);
    const rendered = await page.locator("body").innerText();
    for (const pattern of apologetics) {
      expect(rendered, `${path} apologizes: ${pattern}`).not.toMatch(pattern);
    }
  }
});

test("the switching hub shows the import preview rather than describing it", async ({ page }) => {
  // The mockup mirrors the wizard's preview step: the unrecognized columns and the skipped row are
  // what make "exactly what comes across" credible.
  await page.goto("/switching");
  await expect(
    page.getByRole("heading", {
      name: "The preview reads your file back to you before a row is saved",
    }),
  ).toBeVisible();
  const preview = page.getByRole("img", { name: /import preview/i });
  await expect(preview).toBeVisible();
  await expect(preview.getByText(/Not recognized, so ignored/)).toBeVisible();
  // `exact`, so case-sensitive: the mockup also carries a "Skipped" stat tile.
  await expect(preview.getByText("skipped", { exact: true })).toBeVisible();
});

test("every public marketing page unfurls as a card, not a bare URL", async ({ page }) => {
  // These pages get pasted into chat groups, and a missing Open Graph block fails only in someone
  // else's chat window.
  for (const path of [
    "/",
    "/product",
    "/pricing",
    "/about",
    "/switching",
    "/switching/spreadsheet",
    "/switching/eve",
    "/product/waivers",
  ]) {
    await page.goto(path);
    // `.first()`: a dynamic hole can insert a second, identical tag.
    const content = async (selector: string) =>
      await page.locator(selector).first().getAttribute("content");

    expect(await content('meta[property="og:title"]'), `${path} og:title`).toBeTruthy();
    expect(await content('meta[property="og:description"]'), `${path} og:description`).toBeTruthy();
    expect(await content('meta[property="og:url"]'), `${path} og:url`).toContain(
      path === "/" ? "/" : path,
    );
    // A page's own `openGraph` block replaces the root layout's rather than merging into it.
    expect(await content('meta[property="og:site_name"]'), `${path} og:site_name`).toBe("DiveDay");
    expect(await content('meta[property="og:type"]'), `${path} og:type`).toBe("website");
    // `summary_large_image` wherever the shared card applies, asserted with its image: a large-image card
    // with no image unfurls worse than a small one. A segment's own `opengraph-image.tsx` overrides it.
    expect(await content('meta[property="og:image"]'), `${path} og:image`).toMatch(/^https?:\/\//);
    expect(await content('meta[name="twitter:card"]'), `${path} twitter:card`).toBe(
      "summary_large_image",
    );
    expect(await content('meta[name="twitter:title"]'), `${path} twitter:title`).toBeTruthy();
    expect(
      await content('meta[name="twitter:description"]'),
      `${path} twitter:description`,
    ).toBeTruthy();
  }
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
    .getByRole("button", { name: "Try the live demo" })
    .click();

  await expect(page).toHaveURL(/\/shop\//);
  await expect(page.getByText("Demo shop")).toBeVisible();
});

/**
 * **The marketing pages render their body once, in the reader's own language.** A default-locale
 * fallback body swapped for the negotiated one tears down DOM state a reader may have touched, and
 * no en-US test can see it. An init script watches the document from its creation and records
 * whether English body copy is ever present, however briefly; the first frame must be a skeleton.
 * The markers are body copy: the nav and footer fallbacks still render default-locale chrome.
 */
test.describe("with Accept-Language: es", () => {
  test.use({ locale: "es-ES" });

  /** One phrase per page, unique to its body and absent from the chrome. */
  const bodyCopy = {
    "/": {
      english: "Every diver booked, signed, checked, and accounted for",
      spanish: "Cada buceador reservado, firmado, verificado y localizado",
    },
    "/product": {
      english: "From the first booking to the roll call after the last dive",
      spanish: "De la primera reserva al pase de lista después de la última inmersión",
    },
    "/pricing": {
      // The title also names the navigation link: watch body-only copy.
      english: diverTranslator("en-US")("marketing.pricing.lockNote"),
      spanish: diverTranslator("es-ES")("marketing.pricing.lockNote"),
      heading: diverTranslator("es-ES")("marketing.pricing.heroTitle"),
    },
    // `/switching` renders its skeleton from an in-page `<Suspense>`: a `loading.tsx` would also bound
    // `/switching/[competitor]`.
    "/switching": {
      english: diverTranslator("en-US")("switching.hub.title"),
      spanish: diverTranslator("es-ES")("switching.hub.title"),
    },
    "/switching/spreadsheet": {
      english: diverTranslator("en-US")("switching.spreadsheet.title"),
      spanish: diverTranslator("es-ES")("switching.spreadsheet.title"),
    },
    // `/about`'s `h1` is also its `<title>`, which React hoists into `<head>` a beat after it streams as
    // body text, so the marker is the hero's tie sentence; `heading` says the page has rendered.
    "/about": {
      english: "That story is why we built DiveDay.",
      spanish: "Por esa historia construimos DiveDay.",
      heading: "Por qué existe DiveDay",
    },
  } as const;

  // Each cold page gets the same test budget; do not make six navigations share it.
  for (const [path, copy] of Object.entries(bodyCopy)) {
    test(`${path} never paints a body in a language its reader did not ask for`, async ({
      page,
    }) => {
      await page.addInitScript(
        (markers: string[]) => {
          const seen: string[] = [];
          window.__englishBodyEverSeen = seen;
          const look = () => {
            const text = document.body?.textContent ?? "";
            for (const marker of markers) {
              if (text.includes(marker) && !seen.includes(marker)) seen.push(marker);
            }
          };
          look();
          // Parser-inserted nodes generate mutation records too, so a one-frame fallback is seen.
          new MutationObserver(look).observe(document, {
            childList: true,
            subtree: true,
            characterData: true,
          });
        },
        Object.values(bodyCopy).map((copy) => copy.english),
      );

      await page.goto(path);
      // Rendered in the reader's language: anything recorded was on screen before this.
      const heading = "heading" in copy ? copy.heading : copy.spanish;
      await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
      const seen = await page.evaluate(() => window.__englishBodyEverSeen ?? []);
      expect(seen, `${path} painted default-locale body copy before its own`).toEqual([]);
    });
  }

  test("/product's directory takes an es-ES reader to the feature they asked for", async ({
    page,
  }) => {
    // The directory is the first interactive thing under the hero, which a double render would spoil.
    await page.goto("/product");

    const entry = page
      .getByRole("main")
      .getByRole("link", { name: /^Manifiesto del barco y pase de lista/ });
    await expect(entry).toHaveAttribute("href", "/product/boat-manifest");
    await entry.click();
    await expect(page).toHaveURL(/\/product\/boat-manifest$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Pasa lista por nombre a cada buceador después de cada inmersión, con o sin señal",
    );
  });
});

test("the legal pages are published, honest about what is unsettled, and reachable", async ({
  page,
}) => {
  // DiveDay stores shops' divers' waivers, medical answers and cert evidence; this page says what
  // happens to them.
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(privacyTitleCopy);

  // The sub-processor list reads as exhaustive, so it has to be: a new third party in the app fails
  // here until the page names it.
  for (const processor of ["Stripe", "AWS", "Meta", "Vercel", "Neon", "Anthropic", "Sentry"]) {
    await expect(page.getByRole("term").filter({ hasText: processor }).first()).toBeVisible();
  }

  // The Chrome Web Store listing's privacy URL is /privacy#extension: the anchor is a published address.
  const extension = page.locator("section#extension");
  await expect(extension.getByRole("heading", { level: 2 })).toHaveText(
    "The certification-check extension",
  );
  await expect(extension.getByRole("term").filter({ hasText: "What it never does" })).toBeVisible();

  // The retention windows are RETENTION_DAYS as prose. "Attempts": notification_deliveries holds one
  // row per send attempt.
  await expect(page.getByText("Staff activity history: 3 years.")).toBeVisible();
  await expect(
    page.getByText("Message delivery attempts: 400 days", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("Payment event history: 7 years", { exact: false })).toBeVisible();

  // H-20260730-evidence-retention-period-deletion is open, so the page says so rather than inventing a
  // number. Anchored to the <dt>: `getByText` substring-matches the opening paragraph too.
  await expect(page.getByRole("term").filter({ hasText: "Still being decided" })).toBeVisible();

  await page.goto("/terms");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("What we owe each other");
  // Conceded loudly: there is no uptime guarantee.
  await expect(page.getByRole("heading", { name: "What we do not promise" })).toBeVisible();

  // The percent plan's fee clause quotes the configured public rate, or the agreed one when none.
  const percentTerms = termsFor("percent_of_volume", offerConfig);
  await expect(
    page.getByText(
      percentTerms.basisPoints > 0
        ? diverTranslator("en-US")(
            "marketing.terms.percentPlan.feeBody",
            planCopyParams(percentTerms, "en-US"),
          )
        : diverTranslator("en-US")("marketing.terms.percentPlan.feeBodyAgreed"),
      { exact: true },
    ),
  ).toBeVisible();

  // Both pages say who operates DiveDay, once (src/features/public-site/company-identity.ts).
  for (const route of ["/privacy", "/terms"]) {
    await page.goto(route);
    await expect(page.getByText(/operated by Pseudorandom LLC/)).toHaveCount(1);
  }

  // **The footer is the only route to either page from anywhere on the site**, and the SES production
  // access case points a reviewer to it.
  await page.goto("/");
  const footer = page.getByRole("contentinfo");
  await expect(footer.getByRole("link", { name: /privacy/i })).toHaveAttribute("href", "/privacy");
  await expect(footer.getByRole("link", { name: /terms/i })).toHaveAttribute("href", "/terms");
});

test("the mobile marketing menu keeps a demo door and returns keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const menu = nav.getByRole("button", { name: "Menu", exact: true });
  await expect(nav.getByRole("button", { name: "Try the live demo" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Product", exact: true })).toBeHidden();
  await expect(menu).toHaveAttribute("data-hydrated", "true");
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("link", { name: "Product", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
  await menu.click();
  await nav.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("guide contents reveal the complete spreadsheet reference on the same page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/switching/spreadsheet");
  const reference = page.locator("details#columns");
  await expect(reference).not.toHaveAttribute("open");
  await page
    .getByRole("navigation", { name: "On this page" })
    .getByRole("link", { name: "Spreadsheet field reference" })
    .click();
  await expect(page).toHaveURL(/\/switching\/spreadsheet#columns$/);
  await expect(reference).toHaveAttribute("open", "");
  await expect(reference.getByRole("heading", { name: "Identity and contact" })).toBeVisible();
  await reference.locator("summary").click();
  await expect(reference).not.toHaveAttribute("open");
  await page
    .getByRole("navigation", { name: "On this page" })
    .getByRole("link", { name: "Spreadsheet field reference" })
    .click();
  await expect(reference).toHaveAttribute("open", "");
  await expect(reference.getByRole("heading", { name: "Identity and contact" })).toBeInViewport();
});

for (const [route, scene] of [
  ["/product/online-booking", "harbor"],
  ["/product/website", "harbor"],
  ["/product/courses", "classroom"],
  ["/product/rental-gear", "gear-handover"],
] as const) {
  test(`editorial illustration loads without replacing product proof on ${route}`, async ({
    page,
  }) => {
    await page.goto(route);
    const illustration = page.locator(`[data-marketing-illustration="${scene}"]`);
    await illustration.scrollIntoViewIfNeeded();
    await expect(illustration.getByRole("img")).toBeVisible();
    await expect(illustration.getByRole("img")).toHaveAttribute(
      "alt",
      diverTranslator("en-US")(`marketing.illustrations.${scene}Alt`),
    );
    await expect(illustration.locator("figcaption")).toHaveCount(0);
    await expect
      .poll(() => illustration.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await expect(
      page.getByRole("button", { name: "Try the live demo", exact: true }).first(),
    ).toBeVisible();
    const slots = [];
    for (const viewport of [390, 768, 1280, 1920]) {
      await page.setViewportSize({ width: viewport, height: 900 });
      const box = await illustration.locator("img").boundingBox();
      if (!box) throw new Error("Editorial image has no rendered box");
      expect(box.width).toBeGreaterThan(0);
      expect(box.width).toBeLessThanOrEqual(viewport);
      expect(box.width / box.height).toBeCloseTo(1.5, 2);
      slots.push({ viewport, width: box.width });
    }
    await test.info().attach("editorial-slot-widths", {
      body: JSON.stringify({ route, scene, slots }),
      contentType: "application/json",
    });
  });
}

test("each page's closing band offers the founder's 20-minute call once, and the heroes do not repeat it", async ({
  page,
}) => {
  const call = page.getByRole("link", {
    name: diverTranslator("en-US")("marketing.common.bookCall"),
  });
  for (const path of [
    "/",
    "/product",
    "/product/waivers",
    "/pricing",
    "/about",
    "/switching",
    "/switching/spreadsheet",
    "/switching/fareharbor",
  ]) {
    await page.goto(path);
    await expect(call).toHaveCount(1);
    await expect(call).toHaveAttribute("href", /^https:\/\/calendar\.app\.google\//);
  }
});

// The cold email's page asks in the email's order: reply, call, then the demo at the close, tagged
// `hello` or `hello-close`. Kept out of search, so its tap count is the email's.
test("the email-link page asks for a reply first and tags its doors", async ({ page }) => {
  const t = diverTranslator("en-US");
  await page.goto("/hello");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(t("marketing.hello.heroTitle"));
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

  const replies = page.getByRole("link", { name: t("marketing.hello.reply") });
  await expect(replies).toHaveCount(2);
  await expect(replies.first()).toHaveAttribute("href", /^mailto:aaron@dive\.day\?subject=/);

  const calls = page.getByRole("link", { name: t("marketing.common.bookCall") });
  await expect(calls.first()).toHaveAttribute("href", /utm_content=hello$/);
  await expect(calls.last()).toHaveAttribute("href", /utm_content=hello-close$/);

  // One demo door in the page itself (the nav keeps its own), at the close, posting its tag.
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: t("marketing.common.tryDemo") })).toHaveCount(1);
  await expect(main.locator('input[name="source"]')).toHaveValue("hello-close");

  await expect(page.getByText(t("marketing.hello.price", offerParams))).toBeVisible();
});
