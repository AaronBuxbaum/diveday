/** Visual captures: the front door: marketing, pricing, sign-in and its notices, onboarding, the legal and switching pages, the feature pages, and a freshly set-up shop. */

import type { Page } from "@playwright/test";
import { z } from "zod";
import { LISTED_SHOP_SLUGS } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { type FeaturePageSlug, featurePagePath } from "../src/lib/public-site/feature-pages";
import { publicFindMyBookingPath } from "../src/lib/public-site/public-routes";
import { enrollSignInChallenge, startSignInChallenge } from "./auth-challenge";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openNewGuestForm } from "./helpers";
import { E2E_FROZEN_CLOCK } from "./servers";
import { mintOnboardFormPath } from "./setup-link";
import { seedFacts } from "./shop-facts";
import {
  capture,
  diverCopy,
  FLOW_TIMEOUT_MS,
  installVisualBuildGuard,
  SPANISH,
  SURFACE_TIMEOUT_MS,
  VISUAL_STEP_BOUNDS,
} from "./visual-harness";

const emailPreviews = z.object({
  previews: z.array(z.object({ kind: z.string(), message: z.object({ html: z.string() }) })),
});

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

/** Capture the group chat at its end and the walkthrough at its first, still frame. */
async function openStillLanding(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator("[data-chat-end]").waitFor();
}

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

      /** **The counter's QR door**: the form a walk-in fills in before any booking exists. */
      test(`the shopfront's register form renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/s/blue-mantis/register");
        await expect(page.locator("form[data-hydrated='true']")).toBeVisible();
        await page.getByRole("heading", { level: 1 }).waitFor();
        await page.getByRole("button", { name: "Send it to the shop" }).waitFor();
        await page.mouse.move(0, 0);
        await capture(page, "shopfront-register", scheme);
      });

      for (const locale of ["en-US", SPANISH] as const) {
        test.describe(`registration certification ${locale}`, () => {
          test.use({ locale });
          test(`native agency selection reveals the existing declaration fields (${scheme})`, async ({
            page,
          }) => {
            const words = diverTranslator(locale);
            await page.goto("/s/blue-mantis/register");
            await expect(page.locator("form[data-hydrated='true']")).toBeVisible();
            const agency = page.getByLabel(words("register.agencyLabel"));
            const level = page.getByLabel(words("register.levelLabel"));
            const number = page.getByLabel(words("register.identifierLabel"));
            await expect(page.getByText(words("register.uncertified"))).toBeVisible();
            await expect(level).toBeHidden();
            await expect(number).toBeHidden();
            await capture(page, "shopfront-register-uncertified", scheme, {
              ...(locale === SPANISH ? { locale: SPANISH } : {}),
            });
            await agency.selectOption("padi");
            await expect(level).toBeVisible();
            await level.selectOption("rescue");
            await number.fill("PADI-778899");
            await capture(page, "shopfront-register-certified", scheme, {
              ...(locale === SPANISH ? { locale: SPANISH } : {}),
            });
            await agency.selectOption("");
            await expect(level).toBeHidden();
            await agency.selectOption("padi");
            await expect(level).toHaveValue("rescue");
            await expect(number).toHaveValue("PADI-778899");
          });

          if (scheme === "light") {
            test("200% text size keeps populated certification disclosures readable and keyboard reachable", async ({
              page,
            }) => {
              const words = diverTranslator(locale);
              await page.goto("/s/blue-mantis/register");
              const form = page.locator("form[data-hydrated='true']");
              await expect(form).toBeVisible();
              // Root text size, as the course-form accessibility coverage uses: text enlargement, not zoom.
              await page.evaluate(() => {
                document.documentElement.style.fontSize = "200%";
              });
              await page.getByLabel(words("register.nameLabel")).fill("María Fernanda Rodríguez");
              await page.getByLabel(words("register.emailLabel")).fill("maria@example.test");
              await page.getByLabel(words("register.phoneLabel")).fill("+1 305 555 0147");
              await expect(form.locator("#phone ~ [id$='-description']")).toBeVisible();
              await page.getByLabel(words("register.wetsuitLabel")).fill("XL tall");
              await page.getByLabel(words("register.bootLabel")).fill("US 10 / EU 43");
              await page.getByLabel(words("register.finLabel")).fill("XL open heel");
              const agency = page.getByLabel(words("register.agencyLabel"));
              const level = page.getByLabel(words("register.levelLabel"));
              const number = page.getByLabel(words("register.identifierLabel"));
              const overflowChecks: {
                page: boolean;
                controls: string[];
                labels: (string | undefined)[];
              }[] = [];
              const headingChecks: boolean[] = [];
              const readable = async () => {
                await expect
                  .poll(async () =>
                    page.locator("[data-chrome-natural]").evaluate((header) => {
                      const token = Number.parseFloat(
                        getComputedStyle(document.documentElement).getPropertyValue("--chrome-h"),
                      );
                      return Math.abs(token - header.getBoundingClientRect().height);
                    }),
                  )
                  .toBeLessThanOrEqual(1);
                const heading = await page
                  .getByRole("heading", { level: 1 })
                  .evaluate((element) => {
                    const bounds = element.getBoundingClientRect();
                    const range = document.createRange();
                    range.selectNodeContents(element);
                    const lines = [...range.getClientRects()].map((rect) => ({
                      left: rect.left,
                      right: rect.right,
                    }));
                    const viewport = document.documentElement.clientWidth;
                    return {
                      viewport,
                      bounds: { left: bounds.left, right: bounds.right },
                      lines,
                      outsideViewport: lines.some(
                        (line) => line.left < -1 || line.right > viewport + 1,
                      ),
                    };
                  });
                headingChecks.push(heading.outsideViewport);
                await test.info().attach(`enlarged-heading-${page.viewportSize()?.width}`, {
                  body: JSON.stringify(heading, null, 2),
                  contentType: "application/json",
                });
                const chrome = await page.locator("[data-chrome-bar]").evaluate((header) => {
                  const bounds = header.getBoundingClientRect();
                  return {
                    viewport: window.innerWidth,
                    header: { top: bounds.top, bottom: bounds.bottom, height: bounds.height },
                    token: getComputedStyle(document.documentElement).getPropertyValue(
                      "--chrome-h",
                    ),
                    controls: [...header.querySelectorAll("a, button")].map((control) => {
                      const rect = control.getBoundingClientRect();
                      return {
                        name: control.textContent?.trim() || control.getAttribute("aria-label"),
                        top: rect.top,
                        bottom: rect.bottom,
                        left: rect.left,
                        right: rect.right,
                        outsideHeader: rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1,
                      };
                    }),
                  };
                });
                await test.info().attach(`enlarged-header-${page.viewportSize()?.width}`, {
                  body: JSON.stringify(chrome, null, 2),
                  contentType: "application/json",
                });
                const overflow = await form.evaluate((element) => {
                  const width = document.documentElement.clientWidth;
                  return {
                    page: document.documentElement.scrollWidth > width + 1,
                    controls: [...element.querySelectorAll("input, select, button")].flatMap(
                      (control) => {
                        const bounds = control.getBoundingClientRect();
                        return bounds.width > 0 && (bounds.left < -1 || bounds.right > width + 1)
                          ? [control.getAttribute("name") ?? control.tagName]
                          : [];
                      },
                    ),
                    labels: [
                      ...element.querySelectorAll("label, legend, p, [id$='-description']"),
                    ].flatMap((label) => {
                      const bounds = label.getBoundingClientRect();
                      if (bounds.width === 0) return [];
                      const range = document.createRange();
                      range.selectNodeContents(label);
                      return [...range.getClientRects()].some(
                        (rect) => rect.left < bounds.left - 1 || rect.right > bounds.right + 1,
                      )
                        ? [label.textContent?.trim()]
                        : [];
                    }),
                  };
                });
                // Finish the whole capture matrix before reporting a geometry failure, so the state stays reviewable.
                overflowChecks.push(overflow);
              };
              await expect(level).toBeHidden();
              await expect(number).toBeHidden();
              await capture(page, "shopfront-register-uncertified-text-200", scheme, {
                ...(locale === SPANISH ? { locale: SPANISH } : {}),
                beforeShot: readable,
              });
              await agency.selectOption("padi");
              await level.selectOption("rescue");
              await number.fill("PADI-778899");
              await capture(page, "shopfront-register-certified-text-200", scheme, {
                ...(locale === SPANISH ? { locale: SPANISH } : {}),
                beforeShot: async () => {
                  await agency.focus();
                  await page.keyboard.press("Tab");
                  await expect(level).toBeFocused();
                  await page.keyboard.press("Tab");
                  await expect(number).toBeFocused();
                  await readable();
                },
              });
              expect(headingChecks).toEqual([false, false, false, false]);
              expect(overflowChecks).toEqual([
                { page: false, controls: [], labels: [] },
                { page: false, controls: [], labels: [] },
                { page: false, controls: [], labels: [] },
                { page: false, controls: [], labels: [] },
              ]);
            });
          }
        });
      }

      /**
       * **The night-before reminder** (H-20261022-reminder-fly-safe-in): the fly-safe rule in hours, never
       * a clock time. The email as sent, from the preview route's fixture notification.
       */
      test(`the night-before reminder email says the fly-safe hours (${scheme})`, async ({
        page,
        request,
      }) => {
        const response = await request.get("/api/test/email-previews");
        expect(response.ok()).toBe(true);
        const { previews } = emailPreviews.parse(await response.json());
        const reminder = previews.find((preview) => preview.kind === "trip_reminder_24h");
        if (!reminder) throw new Error("no night-before reminder preview");
        await page.setContent(reminder.message.html);
        const flySafe = diverTranslator("en-US")("notifications.tripReminder.flySafe", {
          count: 24,
        });
        await page.getByText(flySafe).waitFor();
        await capture(page, "email-reminder-night-before", scheme);
      });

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

      // Where a shop the owner has spoken to is opened, behind the setup key (ADR
      // 20260925-shops-are-set-up-by-hand).
      test(`the onboarding form renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto(await mintOnboardFormPath(page));
        // This route owns a loading.tsx and `goto` resolves while the body streams: the page's own <h1> is the
        // readiness proof, since no skeleton draws one. Same wait below on every route with a loading.tsx.
        await page.locator("h1").first().waitFor();
        await capture(page, "onboard", scheme);
      });

      // What everyone without the key meets at `/onboard`.
      test(`the closed onboarding door renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/onboard");
        await expect(page).toHaveURL(/\/get-set-up\?from=onboard-closed$/);
        await page.locator("h1").first().waitFor();
        await capture(page, "onboard-closed", scheme);
      });

      // Where every "Get set up" door lands (ADR 20261007-setup-request-form).
      test(`the set-up request form renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/get-set-up?from=pricing");
        await page.locator("h1").first().waitFor();
        await capture(page, "get-set-up", scheme);
      });

      // The form as a switching guide's concierge door opens it, "Which one?" answered.
      test(`the set-up form asks which system (${scheme})`, async ({ page }) => {
        await page.goto("/get-set-up?from=switching-fareharbor-concierge");
        await page.locator("h1").first().waitFor();
        await page.getByRole("radio", { name: "FareHarbor" }).waitFor();
        await capture(page, "get-set-up-which-system", scheme);
      });

      // The thank-you page a sent request lands on, with the demo door.
      test(`the set-up request thank-you page renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/get-set-up/sent");
        await page.locator("h1").first().waitFor();
        await capture(page, "get-set-up-sent", scheme);
      });

      // The door for a diver who lost their link: the listed shops.
      test(`the diver's shop picker renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/find-your-booking");
        await page.locator("h1").first().waitFor();
        // The picker lists every public shop in the shared database, so only the seeded ones stay in frame,
        // or another capture's shop changes the picture with test order.
        await page.getByRole("list", { name: diverCopy("findYourBooking.listLabel") }).waitFor();
        await page.evaluate((kept) => {
          for (const item of document.querySelectorAll("main ul > li")) {
            const href = item.querySelector("a")?.getAttribute("href") ?? "";
            if (!kept.includes(href)) item.remove();
          }
        }, LISTED_SHOP_SLUGS.map(publicFindMyBookingPath));
        await expect(
          page
            .getByRole("list", { name: diverCopy("findYourBooking.listLabel") })
            .getByRole("listitem"),
        ).toHaveCount(LISTED_SHOP_SLUGS.length);
        await capture(page, "find-your-booking", scheme);
      });

      for (const locale of ["en-US", SPANISH] as const) {
        test.describe(`sign-in challenge ${locale}`, () => {
          // The browser locale also sets Accept-Language: keep only setup in English via the reader cookie.
          test.use({
            locale,
            storageState: {
              cookies: [
                {
                  name: "diveday_locale",
                  value: "en-US",
                  domain: "127.0.0.1",
                  path: "/",
                  expires: -1,
                  httpOnly: false,
                  secure: false,
                  sameSite: "Lax",
                },
              ],
              origins: [],
            },
          });
          test(`the code-only sign-in states render true to the design ${locale} (${scheme})`, async ({
            page,
            privateShop,
          }) => {
            test.setTimeout(FLOW_TIMEOUT_MS);
            await enrollSignInChallenge(page, privateShop.slug);
            if (locale === SPANISH)
              await page
                .context()
                .addCookies([
                  { name: "diveday_locale", value: SPANISH, url: new URL(page.url()).origin },
                ]);
            await startSignInChallenge(page, privateShop.ownerEmail, locale);
            const words = diverTranslator(locale);
            const captureOptions = locale === SPANISH ? { locale: SPANISH } : {};
            await capture(page, "sign-in-second-factor-direct", scheme, captureOptions);
            await page
              .getByRole("textbox", { name: words("account.signIn.twoFactorCode") })
              .fill("AAAAAA");
            await page
              .getByRole("button", { name: words("account.signIn.verify"), exact: true })
              .click();
            await expect(page).toHaveURL(/\/sign-in\?error=invalid-code$/);
            await expect(
              page.getByRole("alert").filter({ hasText: words("account.signIn.invalidCode") }),
            ).toBeVisible();
            await capture(page, "sign-in-second-factor-invalid", scheme, captureOptions);
            let release!: () => void;
            let continued!: () => void;
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            const delivered = new Promise<void>((resolve) => {
              continued = resolve;
            });
            await page.route("**/sign-in*", async (route) => {
              if (route.request().method() === "POST") {
                await gate;
                await route.continue();
                continued();
              } else await route.continue();
            });
            try {
              await page
                .getByRole("textbox", { name: words("account.signIn.twoFactorCode") })
                .fill("AAAAAA");
              await page
                .getByRole("button", { name: words("account.signIn.verify"), exact: true })
                .click();
              await expect(
                page.getByRole("button", { name: words("account.signIn.signingIn"), exact: true }),
              ).toBeDisabled();
              await expect(
                page.getByRole("alert").filter({ hasText: words("account.signIn.invalidCode") }),
              ).toBeHidden();
              await capture(page, "sign-in-second-factor-pending", scheme, captureOptions);
            } finally {
              release();
              await delivered;
              await page.unroute("**/sign-in*");
            }
            await expect(
              page.getByRole("button", { name: words("account.signIn.verify"), exact: true }),
            ).toBeEnabled();
            await seedFacts(page.request, ["authChallengeExpired"], { slug: privateShop.slug });
            await page.reload();
            await expect(
              page.getByLabel(words("account.common.password"), { exact: true }),
            ).toBeVisible();
            await capture(page, "sign-in-second-factor-expired", scheme, captureOptions);
          });
        });
      }

      test(`the sign-in page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/sign-in");
        await capture(page, "sign-in", scheme);
      });

      // After a signed-out visitor followed a `/shop/**` link, the page offers that shop's public schedule.
      test(`the sign-in shop escape hatch renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/sign-in?callbackUrl=%2Fshop%2Fblue-mantis%2Fdivers");
        await capture(page, "sign-in-shop-escape", scheme);
      });

      test(`email sign-in request and confirmation (${scheme})`, async ({ page }) => {
        await page.goto("/email-sign-in");
        await page.locator("h1").first().waitFor();
        await capture(page, "email-sign-in", scheme);
        await page.goto("/email-sign-in/example-token");
        await page.locator("h1").first().waitFor();
        await capture(page, "email-sign-in-confirm", scheme);
      });

      test(`the forgot-password page renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/forgot-password");
        await page.locator("h1").first().waitFor();
        await capture(page, "forgot-password", scheme);
      });

      // The sent door: `?sent=1` is what the enumeration-safe action redirects to for every outcome, so this
      // is the real page.
      test(`the reset-sent door renders true to the design (${scheme})`, async ({ page }) => {
        await page.goto("/forgot-password?sent=1");
        await page.locator("h1").first().waitFor();
        await capture(page, "forgot-password-sent", scheme);
      });

      // An unrecognized token only ever renders this closed notice.
      test(`the invalid email-verification notice renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/verify/not-a-real-token");
        await page.locator("h1").first().waitFor();
        await capture(page, "verify-invalid", scheme);
      });

      test(`the invalid password-reset notice renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/reset-password/not-a-real-token");
        await page.locator("h1").first().waitFor();
        await capture(page, "reset-password-invalid", scheme);
      });

      test(`the invalid unsubscribe notice renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/unsubscribe/not-a-real-token");
        await page.locator("h1").first().waitFor();
        await capture(page, "unsubscribe-invalid", scheme);
      });

      test(`the invalid contact-confirmation notice renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/confirm-contact/not-a-real-token");
        await page.locator("h1").first().waitFor();
        await capture(page, "confirm-contact-invalid", scheme);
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

      /**
       * A freshly onboarded shop: the real empty queue, which the seeded demo never shows, and its Settings >
       * Billing page, which demo shops lack. The onboardForm fixture tears down only the shop its own setup
       * link created, so repeats reuse the visible slug safely.
       */
      test(`a freshly onboarded shop's Today tab renders true to the design (${scheme})`, async ({
        page,
        onboardForm,
      }) => {
        // A real sign-up flow, then two captures.
        test.setTimeout(FLOW_TIMEOUT_MS);
        // Deterministic, not Date.now(): this slug renders on screen, and no clock fixture freezes a value read
        // in the Node test process.
        const unique = `today-empty-${scheme}`;
        await page.goto(onboardForm);
        await page
          .locator('input[name="shopName"]')
          .filter({ visible: true })
          .fill("Fresh Shop E2E");
        await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
        await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Nour Haddad");
        await page
          .locator('input[name="ownerEmail"]')
          .filter({ visible: true })
          .fill(`${unique}@example.com`);
        await page
          .locator('input[name="ownerPassword"]')
          .filter({ visible: true })
          .fill("owner-pass-123");
        await page.getByRole("button", { name: "Create your shop" }).click();
        await page.waitForURL(new RegExp(`/shop/${unique}$`));
        await page.getByRole("heading", { name: "First morning" }).waitFor();
        // The setup ledger leads the day spine as its own group (ADR 20260827-first-light).
        await expect(page.getByRole("heading", { name: "Nothing is waiting on you" })).toHaveCount(
          0,
        );
        await capture(page, "today-empty", scheme);

        // **The page this shop is told to paste on its website**, before it has any data.
        await page.goto(`/s/${unique}`);
        // A shop this new lands in the quiet state, worded as a shop that has not started.
        await page.getByRole("heading", { name: "Nothing on the water for a while" }).waitFor();
        // **Day zero is a shape, not a failure state** (ADR 20260827-clearwater-surface-language): with no
        // boat to book, the date-request composer is the primary action.
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(
          diverCopy("schedule.title"),
        );
        await expect(page.getByRole("link", { name: "Fresh Shop E2E" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Fresh Shop E2E" })).toHaveCount(0);
        await expect(page.getByText(diverCopy("inquiry.contactHint"))).toBeVisible();
        await expect(page.getByRole("region", { name: "Next boat with space" })).toHaveCount(0);
        await expect(page.getByRole("link", { name: "Book this boat" })).toHaveCount(0);
        await capture(page, "public-schedule-new-shop", scheme);
        // In the quiet state the composer comes up open, with no disclosure to click.
        await expect(page.locator("details#request-a-date > summary")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();

        // **The board before anything is on it**: the header stands down and the empty state holds the one door.
        await page.goto(`/shop/${unique}/schedule/board`);
        await page.getByRole("heading", { name: "Nothing upcoming on the board" }).waitFor();
        await capture(page, "schedule-builder-empty", scheme);

        // Settings > Billing, with the billing env absent as in every e2e build.
        await page.goto(`/shop/${unique}/settings/billing`);
        await page.getByRole("heading", { name: "Your plan" }).waitFor();
        await capture(page, "settings-billing", scheme);

        // **The Gear page before a fleet exists**: no other shop in the suite has no gear.
        await page.goto(`/shop/${unique}/gear`);
        await page.getByRole("heading", { name: "No gear on the register yet" }).waitFor();
        await capture(page, "gear-empty", scheme);
      });

      /**
       * The bookable moment: the first departure on the board is the one instant the created notice grows
       * into a share card (behavior in first-ten-minutes.spec.ts). The slug renders in the card, so it is
       * fixed per scheme.
       */
      test(`the first bookable moment renders true to the design (${scheme})`, async ({
        page,
        onboardForm,
      }) => {
        test.setTimeout(FLOW_TIMEOUT_MS);
        const unique = `bookable-${scheme}`;
        await page.goto(onboardForm);
        await page
          .locator('input[name="shopName"]')
          .filter({ visible: true })
          .fill("Bookable Moment E2E");
        await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
        await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Nour Haddad");
        await page
          .locator('input[name="ownerEmail"]')
          .filter({ visible: true })
          .fill(`${unique}@example.com`);
        await page
          .locator('input[name="ownerPassword"]')
          .filter({ visible: true })
          .fill("owner-pass-123");
        await page.getByRole("button", { name: "Create your shop" }).click();
        await page.waitForURL(new RegExp(`/shop/${unique}$`));

        // Dated off the frozen clock so the card and queue render identically per run.
        await page.goto(`/shop/${unique}/schedule/board?add=1`);
        const tomorrow = new Date(Date.parse(E2E_FROZEN_CLOCK) + 24 * 60 * 60 * 1000)
          .toISOString()
          .slice(0, 10);
        await page.locator('input[name="title"]').fill("Two-Tank Morning Reef");
        await page.locator('input[name="date"]').fill(tomorrow);
        await page.getByLabel("Departs").fill("08:00");
        await page.getByLabel("Returns").fill("12:30");
        await page.getByRole("button", { name: "Put it on the board" }).click();
        await page.waitForURL(new RegExp(`/shop/${unique}\\?created=`));
        await page.getByRole("heading", { name: "Your shop is bookable" }).waitFor();
        await capture(page, "today-first-bookable", scheme);

        // The orientation's compressed line, which renders once a non-demo shop that has not dismissed
        // orientation has a queue row. One hand-entered diver owes a waiver, which gives Today that row.
        await page.goto(`/shop/${unique}?call=1`);
        // The departure card links to its add band; its title links to the departure.
        await page.locator('a[href*="?add=1"][aria-label*="Two-Tank Morning Reef"]').click();
        await page.waitForURL(/\/trips\/[^/?]+\?add=1/);
        await openNewGuestForm(page);
        await page.waitForURL(/\/divers\?add=1&/);
        await page.getByLabel("Full name").fill("Marisol Vega");
        await page.getByLabel("Email", { exact: true }).fill(`marisol-${scheme}@example.com`);
        await page.getByRole("button", { name: "Add to trip" }).click();
        await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);

        await page.goto(`/shop/${unique}`);
        // The setup checklist holds the orientation back while it stands; the owner hides it.
        await page.getByRole("button", { name: "Hide setup", exact: true }).click();
        await expect(page.getByRole("button", { name: "Hide setup", exact: true })).toHaveCount(0);
        // The line's own tour link, which is what the line exists to keep.
        await page
          .getByRole("link", { name: "Open Schedule to see this week’s departures." })
          .waitFor();
        // ...and proof it is the line, not the card: both share that link.
        await expect(
          page.getByRole("heading", { name: "New here? A few pointers for your role" }),
        ).toHaveCount(0);
        // The once-ever first-booking moment, live only here (ADR 20260827-first-light): the same page and
        // viewport, so no second capture.
        await expect(page.getByText("Your first booking")).toBeVisible();
        // `.first()`: her name is also on the waiver row her seat created.
        await expect(page.getByText("Marisol Vega").first()).toBeVisible();
        await capture(page, "today-orientation-line", scheme);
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
        await page.getByRole("banner").getByRole("link", { name: "Go to shop" }).waitFor();
        await capture(page, "marketing-nav-signed-in", scheme);
      });
    });
  });
}
