import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import {
  bookASeatAndOpenThread,
  openFirstBookableScheduleTrip,
  payInvoiceThroughWebhook,
} from "./helpers";
import { seedFacts } from "./shop-facts";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const failedCopy = diverTranslator("en-US")("packages.error.failed");

/**
 * **A diver buys a dive package online** (owner decision 2026-10-09; ADR
 * 20260822-a-package-is-entitlements-not-money).
 *
 * The public nav offers Packages only while one is on sale (the page itself
 * says "No packages right now" otherwise), the page is the one form, and Buy raises an invoice on the shop's connected account. This
 * fleet sets no `STRIPE_SECRET_KEY`, so the last step stops at "the payment
 * page didn't open" — which is the proof the action got as far as Stripe with
 * the package's own price, and that it says so rather than pretending.
 *
 * A shop of its own (ADR 20260815-per-test-private-shops): a package is shop
 * configuration, and one written into blue-mantis would survive into the
 * captures that photograph that shop.
 */
test("a shop's packages earn a tab, and Buy goes to Stripe or says why not", async ({
  page,
  request,
  privateShop,
}) => {
  // A mint, a sign-in and a staff save before the public half starts.
  test.setTimeout(90_000);
  const SHOP = privateShop.slug;
  const nav = page.getByRole("navigation", { name: /.+/ }).filter({ hasText: "Schedule" });

  // Nothing on sale: no tab, and the URL answers quietly with a door to the
  // schedule rather than a 404 (UX review 2026-10-10, item 18).
  await page.goto(`/s/${SHOP}`);
  await expect(nav.getByRole("link", { name: diver("packages.navLabel") })).toHaveCount(0);
  await page.goto(`/s/${SHOP}/packages`);
  await expect(page.getByRole("heading", { name: diver("packages.none") })).toBeVisible();
  await expect(page.getByRole("link", { name: diver("common.backToSchedule") })).toHaveAttribute(
    "href",
    `/s/${SHOP}`,
  );

  await page.goto(`/shop/${SHOP}/promos`);
  await page.locator("#package-new summary").click();
  await page.getByLabel(staff("settings.main.divePackages.nameLabel")).fill("Ten-dive card");
  await page.getByLabel(staff("settings.main.divePackages.diveCountLabel")).fill("10");
  await page.getByLabel("Price").fill("450");
  await page.getByRole("button", { name: staff("settings.main.divePackages.submit") }).click();
  await expect(page.getByText(staff("settings.main.notice.packageSaved"))).toBeVisible();

  // No connected account yet: the package is a price list and the shop is named as where to
  // buy it, before the diver types anything (diver-public-05).
  await page.goto(`/s/${SHOP}`);
  await nav.getByRole("link", { name: diver("packages.navLabel") }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Dive packages" })).toBeVisible();
  await expect(page.getByText("Ten-dive card", { exact: true })).toBeVisible();
  await expect(page.getByText(/sells these (directly|at the shop) for now/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Buy for $450" })).toHaveCount(0);

  // Connected: the Buy form. This fleet has no Stripe key, so the invoice is attempted and
  // the diver is told plainly that the payment page did not open.
  await seedFacts(request, ["stripeAccount"], { slug: SHOP });
  await page.reload();
  await expect(page.getByRole("radio", { name: /Ten-dive card/ })).toBeChecked();
  // The card's facts are a short list since the visual review of 2026-10-24
  // (B39): the dives, then the price per dive.
  await expect(page.getByText("10 dives", { exact: true })).toBeVisible();
  await expect(page.getByText("$45 a dive", { exact: true })).toBeVisible();

  const buy = page.getByRole("button", { name: "Buy for $450" });
  await expect(buy.locator("xpath=ancestor::form")).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name").fill("Ola Online");
  await page.getByLabel("Email").fill("ola.online@example.com");
  await buy.click();
  await expect(page.getByText(failedCopy)).toBeVisible();
});

/**
 * **"N package dives left" on the diver's own page** (owner decision
 * 2026-10-09; issue #2306). The line rides on the Pay step's paid line, so the
 * diver needs both a paid seat and package dives, and both arrive the way they
 * do in production: one invoice for the seat and a ten-dive card, paid by a
 * signed `invoice.paid` on the real webhook, which settles the seat and grants
 * the dives.
 */
test("a paid package shows the dives left on the diver's page", async ({
  page,
  request,
  privateShop,
}) => {
  test.setTimeout(90_000);
  const SHOP = privateShop.slug;
  const email = "pia.package@example.com";

  // Booked before the shop is connected, so the seat is unpaid rather than sent to Stripe.
  await page.goto(`/s/${SHOP}`);
  await openFirstBookableScheduleTrip(page);
  await bookASeatAndOpenThread(page, "Pia Package", email);
  const thread = page.url();
  await expect(page.getByText(/package dives? left/)).toHaveCount(0);

  const openPackageInvoice = factValue(
    await seedFacts(request, ["stripeAccount", { name: "openPackageInvoice", email }], {
      slug: SHOP,
    }),
    "openPackageInvoice",
  );
  await payInvoiceThroughWebhook(request, openPackageInvoice);

  await page.goto(thread);
  await expect(page.getByText("10 package dives left")).toBeVisible();
});
