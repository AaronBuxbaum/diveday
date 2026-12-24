// The doors into DiveDay and the shop behind them: register, sign in, set up, and the first Today.
import { LISTED_SHOP_SLUGS } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { publicFindMyBookingPath } from "../src/lib/public-site/public-routes";
import { enrollSignInChallenge, startSignInChallenge } from "./auth-challenge";
import { expect, test } from "./fixtures";
import { measureHeading } from "./front-door-steps";
import { E2E_FROZEN_CLOCK } from "./servers";
import { mintOnboardFormPath } from "./setup-link";
import { seedFacts } from "./shop-facts";
import { openNewGuestForm } from "./trip-page-helpers";
import { FLOW_TIMEOUT_MS, SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, diverCopy, installVisualBuildGuard, SPANISH } from "./visual-harness";
import { emailPreviews } from "./wire-shapes";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} mode`, () => {
    // Base viewport for navigation; `capture` resizes for each shot and restores it.
    test.use({ colorScheme: scheme, viewport: { width: 1280, height: 800 } });

    test.describe("public", () => {
      /** **The counter's QR door**: the form a walk-in fills in before any booking exists. */
      test(`the shopfront's register form renders true to the design (${scheme})`, async ({
        page,
      }) => {
        await page.goto("/s/blue-mantis/register");
        await expect(page.locator("form[data-hydrated='true']")).toBeVisible();
        await page.getByRole("heading", { level: 1 }).waitFor();
        await page.getByRole("button", { name: diver("register.submit") }).waitFor();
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
                const heading = await measureHeading(page);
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
        await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
        await page.waitForURL(new RegExp(`/shop/${unique}$`));
        await page.getByRole("heading", { name: staff("shopHome.firstRun.groupLabel") }).waitFor();
        // The setup ledger leads the day spine as its own group (ADR 20260827-first-light).
        await expect(
          page.getByRole("heading", { name: staff("today.todayQueue.emptyHeading") }),
        ).toHaveCount(0);
        await capture(page, "today-empty", scheme);

        // **The page this shop is told to paste on its website**, before it has any data.
        await page.goto(`/s/${unique}`);
        // A shop this new lands in the quiet state, worded as a shop that has not started.
        await page.getByRole("heading", { name: diver("schedule.offSeason.heading") }).waitFor();
        // **Day zero is a shape, not a failure state** (ADR 20260827-clearwater-surface-language): with no
        // boat to book, the date-request composer is the primary action.
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(
          diverCopy("schedule.title"),
        );
        await expect(page.getByRole("link", { name: "Fresh Shop E2E" })).toBeVisible();
        await expect(page.getByRole("region", { name: "Fresh Shop E2E" })).toHaveCount(0);
        await expect(page.getByText(diverCopy("inquiry.contactHint"))).toBeVisible();
        await expect(
          page.getByRole("region", { name: diver("schedule.nextWithSpace.eyebrow") }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("link", { name: diver("schedule.shopfront.bookThisBoat") }),
        ).toHaveCount(0);
        await capture(page, "public-schedule-new-shop", scheme);
        // In the quiet state the composer comes up open, with no disclosure to click.
        await expect(page.locator("details#request-a-date > summary")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();

        // **The board before anything is on it**: the header stands down and the empty state holds the one door.
        await page.goto(`/shop/${unique}/schedule/board`);
        await page.getByRole("heading", { name: diver("schedule.noUpcomingStaff") }).waitFor();
        await capture(page, "schedule-builder-empty", scheme);

        // Settings > Billing, with the billing env absent as in every e2e build.
        await page.goto(`/shop/${unique}/settings/billing`);
        await page.getByRole("heading", { name: staff("billing.plan.heading") }).waitFor();
        await capture(page, "settings-billing", scheme);

        // **The Gear page before a fleet exists**: no other shop in the suite has no gear.
        await page.goto(`/shop/${unique}/gear`);
        await page.getByRole("heading", { name: staff("gear.empty.heading") }).waitFor();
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
        await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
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
        await page.getByRole("button", { name: staff("schedule.builder.putOnBoard") }).click();
        await page.waitForURL(new RegExp(`/shop/${unique}\\?created=`));
        await page
          .getByRole("heading", { name: staff("shopHome.firstBookable.heading") })
          .waitFor();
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
        await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
        await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);

        await page.goto(`/shop/${unique}`);
        // The setup checklist holds the orientation back while it stands; the owner hides it.
        await page
          .getByRole("button", { name: staff("shopHome.firstRun.hide"), exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: staff("shopHome.firstRun.hide"), exact: true }),
        ).toHaveCount(0);
        // The line's own tour link, which is what the line exists to keep.
        await page
          .getByRole("link", { name: staff("shopHome.orientation.roles.owner.tryThis") })
          .waitFor();
        // ...and proof it is the line, not the card: both share that link.
        await expect(
          page.getByRole("heading", { name: staff("shopHome.orientation.heading") }),
        ).toHaveCount(0);
        // The once-ever first-booking moment, live only here (ADR 20260827-first-light): the same page and
        // viewport, so no second capture.
        await expect(page.getByText(staff("shopHome.spine.firstBooking"))).toBeVisible();
        // `.first()`: her name is also on the waiver row her seat created.
        await expect(page.getByText("Marisol Vega").first()).toBeVisible();
        await capture(page, "today-orientation-line", scheme);
      });
    });
  });
}
