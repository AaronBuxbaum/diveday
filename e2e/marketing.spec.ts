// What every public marketing page shares: set-up doors, the about and legal pages, sharing cards,
// Spanish, the mobile menu. The homepage, the product pages and the switching guides have their own
// `marketing-*.spec.ts`.

import { e2eBuildEnv } from "../scripts/e2e-build-env.mjs";
import { heroPriceLine } from "../src/app/_components/hero-price-line";
import { planCopyParams } from "../src/features/money/billing";
import { pricingConfig } from "../src/features/money/pricing-flags";
import { diverTranslator } from "../src/i18n/messages";
import { configuredPricing, termsFor } from "../src/lib/money/billing/pricing-plans";
import { MIGRATION_GUIDES } from "../src/lib/public-site/migration-guides";
import { expect, test } from "./fixtures";
import { mintOnboardFormPath } from "./setup-link";

const diver = diverTranslator("en-US");

const privacyTitleCopy = diverTranslator("en-US")("marketing.privacy.title");

/** The offer the e2e build serves (`PRICING_*` in `e2eBuildEnv`). */
const offerConfig = pricingConfig(e2eBuildEnv());

const offer = configuredPricing(offerConfig);

/** That offer as the copy's figures. */
const offerParams = planCopyParams(offer, "en-US");

/** The price line a hero renders under its doors for that offer. */
const offerHeroLine = heroPriceLine(diverTranslator("en-US"), offer, "en-US");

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

test("a visitor who wants a shop is sent to a person, not a sign-up form", async ({ page }) => {
  // Every shop is set up by hand (ADR 20260925-shops-are-set-up-by-hand): pricing's second door is the
  // tagged set-up request form.
  await page.goto("/pricing");
  await expect(
    page
      .getByRole("main")
      .getByRole("link", { name: diver("marketing.common.getSetUp") })
      .first(),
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
  await expect(page.getByLabel(diver("marketing.setUp.shopName"))).toBeVisible();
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
  const demoDoor = page
    .getByRole("main")
    .getByRole("button", { name: diver("marketing.common.tryDemo") });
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
  await expect(page.getByRole("button", { name: diver("account.onboard.submit") })).toBeVisible();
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
  await expect(
    page.getByRole("heading", { level: 1, name: diver("marketing.about.eyebrow") }),
  ).toBeVisible();
  await expect(page.getByText(/Tom and Eileen Lonergan/).first()).toBeVisible();
  // The tie from the story to the product is the company's, in the plural.
  await expect(page.getByText(/That story is why we built DiveDay/)).toBeVisible();

  // Signed by the founder; the name appears once, as that signature. The page states no CV: the old
  // employers and the team's head count are pinned out by value.
  await expect(
    page.getByRole("heading", { name: diver("marketing.about.peopleTitle") }),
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
    page.getByRole("heading", { name: diver("marketing.about.buildTitle") }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: diver("marketing.about.rules.survivesDock.title") }),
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
      name: diver("marketing.about.rules.noSilentPasses.title"),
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
    has: page.getByRole("heading", { name: diver("marketing.about.buildTitle") }),
  });
  await expect(
    standardsBand.getByRole("button", { name: diver("marketing.common.tryDemo") }),
  ).toBeEnabled();
  await expect(standardsBand.locator(SET_UP_DOOR)).toHaveCount(1);

  // The demo's cost note is stated once, at the first door: repeated under every button it reads as
  // insistence.
  await expect(standardsBand.locator("p", { hasText: "No sign-up and no card" })).toHaveCount(1);
  await expect(aboutMain.locator("p", { hasText: "No sign-up and no card" })).toHaveCount(1);

  // Two positions, each tagged for itself, asserted as a list: the page total is what the split stops.
  const aboutTags = await aboutMain
    .locator('input[name="source"]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("value")));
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

test("no marketing page apologizes for the company's size or age", async ({ page }) => {
  // The facts stay and the self-deprecation is pinned out by name: each of these shipped as a sentence
  // someone thought was honest, so a review will not catch the next. These meet en-US only; es-ES is
  // held by `pnpm check:repo locale`, not this test.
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
    diver("marketing.privacy.extension.heading"),
  );
  await expect(
    extension.getByRole("term").filter({ hasText: diver("marketing.privacy.extension.neverTerm") }),
  ).toBeVisible();

  // The retention windows are RETENTION_DAYS as prose. "Attempts": notification_deliveries holds one
  // row per send attempt.
  await expect(page.getByText(diver("marketing.privacy.keep.activity"))).toBeVisible();
  await expect(
    page.getByText("Message delivery attempts: 400 days", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("Payment event history: 7 years", { exact: false })).toBeVisible();

  // H-20260730-evidence-retention-period-deletion is open, so the page says so rather than inventing a
  // number. Anchored to the <dt>: `getByText` substring-matches the opening paragraph too.
  await expect(
    page.getByRole("term").filter({ hasText: diver("marketing.privacy.keep.reviewTerm") }),
  ).toBeVisible();

  await page.goto("/terms");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    diver("marketing.terms.title"),
  );
  // Conceded loudly: there is no uptime guarantee.
  await expect(
    page.getByRole("heading", { name: diver("marketing.terms.availability.heading") }),
  ).toBeVisible();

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
  const nav = page.getByRole("navigation", { name: diver("nav.mainNavigation") });
  const menu = nav.getByRole("button", { name: diver("nav.menu"), exact: true });
  await expect(nav.getByRole("button", { name: diver("marketing.common.tryDemo") })).toBeVisible();
  await expect(nav.getByRole("link", { name: diver("nav.product"), exact: true })).toBeHidden();
  await expect(menu).toHaveAttribute("data-hydrated", "true");
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(nav.getByRole("link", { name: diver("nav.product"), exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
  await menu.click();
  await nav.getByRole("link", { name: diver("nav.signIn"), exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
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
      page.getByRole("button", { name: diver("marketing.common.tryDemo"), exact: true }).first(),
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
