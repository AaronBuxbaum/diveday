// The public marketing site: the main pages, the switching guides, the feature pages, legal and status.
import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { type FeaturePageSlug, featurePagePath } from "../src/lib/public-site/feature-pages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openStillLanding } from "./front-door-steps";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, diverCopy, installVisualBuildGuard, SPANISH } from "./visual-harness";

const diver = diverTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("public", () => {
      test.describe("Spanish marketing copy", () => {
        test.use({ locale: SPANISH });
        for (const [route, name] of [
          ["/", "landing"],
          ["/about", "about"],
          ["/hello", "hello"],
          ["/product", "product"],
          ["/pricing", "pricing"],
          ["/get-set-up", "get-set-up"],
          ["/switching", "switching-hub"],
          ["/product/website", "feature-website"],
          ["/product/certifications", "feature-certifications"],
          ["/product/messages", "feature-messages"],
          ["/product/schedule", "feature-schedule"],
          ["/product/rental-gear", "feature-rental-gear"],
          ["/product/online-booking", "feature-online-booking"],
          ["/product/waivers", "feature-waivers"],
          ["/product/check-in", "feature-check-in"],
          ["/product/boat-manifest", "feature-boat-manifest"],
          ["/product/dive-sites", "feature-dive-sites"],
          ["/product/courses", "feature-courses"],
          ["/product/payments", "feature-payments"],
        ]) {
          test(`${name} renders the revised copy (${scheme})`, async ({ page }) => {
            if (route === "/") await openStillLanding(page);
            else await page.goto(route);
            await page.getByRole("heading", { level: 1 }).waitFor();
            await capture(page, name, scheme, { locale: SPANISH });
          });
        }
      });

      for (const locale of ["en-US", SPANISH] as const) {
        test.describe(`marketing menu ${locale}`, () => {
          test.use({ locale });
          test(`the mobile marketing menu opens and returns focus (${scheme})`, async ({
            page,
          }) => {
            await page.setViewportSize({ width: 390, height: 844 });
            await openStillLanding(page);
            const words = diverTranslator(locale);
            const nav = page.getByRole("navigation", { name: words("nav.mainNavigation") });
            const menu = nav.getByRole("button", { name: words("nav.menu"), exact: true });
            await expect(menu).toHaveAttribute("data-hydrated", "true");
            await menu.click();
            await expect(
              nav.getByRole("link", { name: words("nav.product"), exact: true }),
            ).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(menu).toHaveAttribute("aria-expanded", "false");
            await expect(menu).toBeFocused();
            await capture(page, "marketing-menu-open", scheme, {
              ...(locale === SPANISH ? { locale: SPANISH } : {}),
              beforeShot: async () => {
                if (await menu.isVisible()) {
                  if ((await menu.getAttribute("aria-expanded")) !== "true") await menu.click();
                  await expect(
                    nav.getByRole("link", { name: words("nav.product"), exact: true }),
                  ).toBeVisible();
                }
              },
            });
          });
        });
      }

      test(`the landing page renders true to the design (${scheme})`, async ({ page }) => {
        await openStillLanding(page);
        await capture(page, "landing", scheme);
      });

      // The walkthrough, one capture per beat, each a stopped walk's first frame. Light only.
      if (scheme === "light") {
        test(`the landing walkthrough shows each beat of one diver's day (${scheme})`, async ({
          page,
        }) => {
          await openStillLanding(page);
          const t = diverCopy;
          const next = page.getByRole("button", { name: t("marketing.home.walk.next") });
          await next.waitFor();
          for (const beat of [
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
          ] as const) {
            await expect(
              page.getByRole("heading", { name: t(`marketing.home.steps.${beat}.title`) }),
            ).toBeVisible();
            await capture(page, `landing-walk-${beat}`, scheme);
            if (beat !== "review") await next.click();
          }
        });
      }

      // The features hub and the pricing page: copy changes here are product changes.
      test(`the product page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/product");
        await expect(
          page.getByRole("img", { name: diverCopy("marketing.home.steps.check.mockupLabel") }),
        ).toBeVisible();
        await capture(page, "product", scheme);
      });

      test(`the pricing page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/pricing");
        await capture(page, "pricing", scheme);
      });

      /**
       * The two legal pages: long unbroken columns of prose, the shape that breaks quietest. Nothing on
       * them is interactive, so the screenshot is the whole test.
       */
      test(`the privacy page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/privacy");
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "privacy", scheme);
      });

      test(`the terms page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/terms");
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "terms", scheme);
      });

      // The page a shop owner opens on their worst morning. The clock is frozen by the harness, so
      // "Last checked …" is stable without a mask (ADR 20260907-external-uptime-monitor).
      test(`the status page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/status");
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "status", scheme);
      });

      // The page the cold email links to.
      test(`the email-link page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/hello");
        await page.getByRole("heading", { level: 1 }).waitFor();
        await capture(page, "hello", scheme);
      });

      test(`the about page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/about");
        await capture(page, "about", scheme);
      });

      // The migration-guides hub, and the only baseline of `ImportPreviewFallback`: read a diff here against
      // its mapped-column chips and skipped row.
      test(`the switching hub renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/switching");
        await page
          .getByRole("heading", { name: diverTranslator("en-US")("switching.hub.title") })
          .waitFor();
        await capture(page, "switching-hub", scheme);
      });

      // The EVE guide stands for the shared composition every guide renders as one numbered move rail.
      test(`the EVE switching guide renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/switching/eve");
        await page
          .getByRole("heading", {
            name: diverTranslator("en-US")("marketing.guides.eve.heroTitle"),
          })
          .waitFor();
        await capture(page, "switching-eve", scheme);
      });

      // The spreadsheet guide: its own first phase, and three rail phases, with no incumbent to cut over from.
      test(`the spreadsheet switching guide renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/switching/spreadsheet");
        await page
          .getByRole("heading", { name: diverTranslator("en-US")("switching.spreadsheet.title") })
          .waitFor();
        await capture(page, "switching-spreadsheet", scheme);
      });

      test(`the alongside switching guide renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/switching/alongside");
        await page
          .getByRole("heading", { name: diverTranslator("en-US")("switching.alongside.title") })
          .waitFor();
        await capture(page, "switching-alongside", scheme);
      });

      // The FareHarbor guide: the coexist-led variant, with the "keep it, or leave it" section.
      test(`the FareHarbor switching guide renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/switching/fareharbor");
        await page
          .getByRole("heading", {
            name: diverTranslator("en-US")("marketing.guides.fareharbor.heroTitle"),
          })
          .waitFor();
        await capture(page, "switching-fareharbor", scheme);
      });

      // The Rezdy guide: the second booking-channel guide.
      test(`the Rezdy switching guide renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/switching/rezdy");
        await page
          .getByRole("heading", {
            name: diverTranslator("en-US")("marketing.guides.rezdy.heroTitle"),
          })
          .waitFor();
        await capture(page, "switching-rezdy", scheme);
      });

      test(`the Peek switching guide renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/switching/peek");
        await page
          .getByRole("heading", {
            level: 1,
            name: diverTranslator("en-US")("marketing.guides.peek.heroTitle"),
          })
          .waitFor();
        await capture(page, "switching-peek", scheme);
      });

      test(`the DiveShop360 switching guide renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/switching/diveshop360");
        await page
          .getByRole("heading", {
            level: 1,
            name: diverTranslator("en-US")("marketing.guides.diveshop360.heroTitle"),
          })
          .waitFor();
        await capture(page, "switching-diveshop360", scheme);
      });

      test(`the Smartwaiver switching guide renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/switching/smartwaiver");
        await page
          .getByRole("heading", {
            level: 1,
            name: diverTranslator("en-US")("marketing.guides.smartwaiver.heroTitle"),
          })
          .waitFor();
        await capture(page, "switching-smartwaiver", scheme);
      });

      // The twelve feature pages share one template, so the screen each draws is what a diff is read
      // against. Spelled out one by one so `scripts/route-coverage.json` finds each name.
      const openFeaturePage = async (page: Page, slug: FeaturePageSlug) => {
        await page.goto(featurePagePath(slug));
        // The route owns a loading.tsx, so the page's own <h1> is the readiness proof.
        await page.getByRole("heading", { level: 1 }).waitFor();
      };

      test(`the online booking feature page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openFeaturePage(page, "online-booking");
        await capture(page, "feature-online-booking", scheme);
      });

      test(`the website feature page renders true to the design (${scheme})`, async ({ page }) => {
        await openFeaturePage(page, "website");
        await capture(page, "feature-website", scheme);
      });

      test(`the waivers feature page renders true to the design (${scheme})`, async ({ page }) => {
        await openFeaturePage(page, "waivers");
        await capture(page, "feature-waivers", scheme);
      });

      test(`the certifications feature page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openFeaturePage(page, "certifications");
        await capture(page, "feature-certifications", scheme);
      });

      test(`the messages feature page renders true to the design (${scheme})`, async ({ page }) => {
        await openFeaturePage(page, "messages");
        await capture(page, "feature-messages", scheme);
      });

      test(`the check-in feature page renders true to the design (${scheme})`, async ({ page }) => {
        await openFeaturePage(page, "check-in");
        await capture(page, "feature-check-in", scheme);
      });

      test(`the boat manifest feature page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openFeaturePage(page, "boat-manifest");
        await capture(page, "feature-boat-manifest", scheme);
      });

      test(`the dive sites feature page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openFeaturePage(page, "dive-sites");
        await capture(page, "feature-dive-sites", scheme);
      });

      test(`the rental gear feature page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await openFeaturePage(page, "rental-gear");
        await capture(page, "feature-rental-gear", scheme);
      });

      test(`the schedule feature page renders true to the design (${scheme})`, async ({ page }) => {
        await openFeaturePage(page, "schedule");
        await capture(page, "feature-schedule", scheme);
      });

      test(`the courses feature page renders true to the design (${scheme})`, async ({ page }) => {
        await openFeaturePage(page, "courses");
        await capture(page, "feature-courses", scheme);
      });

      test(`the payments feature page renders true to the design (${scheme})`, async ({ page }) => {
        await openFeaturePage(page, "payments");
        await capture(page, "feature-payments", scheme);
      });
    });

    /**
     * The marketing header signed in: the CTA slot becomes the way back to the staffer's shop. Its own
     * describe because `signedInAsOwner()` is describe-scoped. On `/find-your-booking`, a short page; the
     * header is identical on every marketing route.
     */
    test.describe("public, signed in", () => {
      signedInAsOwner();

      test(`the marketing header renders true to the design for a signed-in staffer (${scheme})`, async ({
        page,
      }) => {
        // Not `/onboard`: a funnel door wears the wordmark and no bar (#2746).
        await page.goto("/find-your-booking");
        // Wait on the signed-in CTA, not the heading: the heading is in the static shell. Scoped to the
        // banner: the footer streams its own "Go to shop" from another component.
        await page
          .getByRole("banner")
          .getByRole("link", { name: diver("nav.goToShop") })
          .waitFor();
        await capture(page, "marketing-nav-signed-in", scheme);
      });
    });
  });
}
