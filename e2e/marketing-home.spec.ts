import { e2eBuildEnv } from "../scripts/e2e-build-env.mjs";
import { heroPriceLine } from "../src/app/_components/hero-price-line";
import { pricingConfig } from "../src/features/money/pricing-flags";
import { diverTranslator } from "../src/i18n/messages";
import { configuredPricing } from "../src/lib/money/billing/pricing-plans";
import { FEATURE_PAGE_SLUGS, featurePagePath } from "../src/lib/public-site/feature-pages";
import { expect, test } from "./fixtures";

const diver = diverTranslator("en-US");

const demoNoteCopy = diverTranslator("en-US")("marketing.common.demoNote");

/** The offer the e2e build serves (`PRICING_*` in `e2eBuildEnv`). */
const offerConfig = pricingConfig(e2eBuildEnv());

const offer = configuredPricing(offerConfig);

/** The price line a hero renders under its doors for that offer. */
const offerHeroLine = heroPriceLine(diverTranslator("en-US"), offer, "en-US");

test("the homepage hero offers one demo door without a price sentence", async ({ page }) => {
  await page.goto("/");

  // One site-wide name for the demo CTA; `.first()` is the hero, and the close repeats the label.
  await expect(
    page.getByRole("button", { name: diver("marketing.common.tryDemo") }).first(),
  ).toBeVisible();
  // The click's cost is scoped to the demo: it must not promise "no sign-up" for the set-up link.
  await expect(page.getByText(demoNoteCopy).first()).toBeVisible();
  // Exactly three demo buttons: nav, hero and close.
  await expect(page.getByRole("button", { name: diver("marketing.common.tryDemo") })).toHaveCount(
    3,
  );
  // The old label is gone site-wide: one action wearing two names is what the single-label rule stops.
  await expect(page.getByRole("button", { name: "Try the staff app" })).toHaveCount(0);

  // Hero decision density: one primary action, at most one secondary. The chat's controls only
  // operate the sample.
  const heroSection = page.getByRole("main").locator("section").first();
  await expect(heroSection.locator("button:not([disabled]):not([data-try-tap])")).toHaveCount(1);
  // The shop's budget is counted without the one line for a diver: pinned to exactly one link, so it
  // cannot grow into a second budget. It waits behind HOME_DIVER_DOOR until a shop is listed.
  const diverDoor = heroSection.getByRole("link", {
    name: diver("marketing.home.diverDoorLink"),
    exact: true,
  });
  await expect(diverDoor).toHaveCount(0);
  const shopLinks = heroSection
    .getByRole("link")
    .filter({ hasNotText: diver("marketing.home.diverDoorLink") });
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
  const walk = page.getByRole("region", { name: t("marketing.home.walk.label") });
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
  const walk = page.getByRole("region", { name: t("marketing.home.walk.label") });
  // Scroll once the walk has taken over: the page shortens under the reader when it does.
  await expect(walk.locator("ol[data-walk-list]")).toHaveAttribute("data-walk", "");
  const swapsWaitingForAReader = await walk.locator("[data-walk-idle]").evaluate((list) =>
    [...list.querySelectorAll("*")]
      .map((element) => getComputedStyle(element))
      .filter((style) => style.animationName.startsWith("walk-"))
      .map((style) => style.animationPlayState),
  );
  expect(new Set(swapsWaitingForAReader)).toEqual(new Set(["paused"]));
  await walk.scrollIntoViewIfNeeded();
  // The first card holds its page for FIRST_CARD_HOLD_MS before its bar moves; the second starts at
  // once, so a test that waits on the fill opens that one rather than racing the hold.
  await walk
    .getByRole("button", { name: t("marketing.home.walk.goTo", { n: 2 }), exact: true })
    .click();
  const fill = walk.locator("[data-walk-controls] ~ div > button > span > span").last();
  const filled = async () =>
    Number.parseFloat((await fill.evaluate((el) => el.style.transform)).slice(7));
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
    await doors
      .locator("input[name='role']")
      .evaluateAll((inputs) => inputs.map((input) => input.getAttribute("value"))),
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
    diver("marketing.featureChrome.phases.before"),
    diver("marketing.featureChrome.phases.day"),
    diver("marketing.featureChrome.phases.season"),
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
