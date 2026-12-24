import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";
import { openSettingsRow } from "./helpers";
import { seedFacts } from "./shop-facts";

const diver = diverTranslator("en-US");

const t = staffTranslator("en-US");

/**
 * ADR 20260731-shop-currency: `shops.currency` is the one source of truth for
 * what a shop displays and charges, and nothing in the app is allowed to
 * assume dollars.
 *
 * Every test here takes a shop of its own (`privateShop`, ADR
 * 20260815-per-test-private-shops) and drives *its* currency, rather than
 * driving blue-mantis's and putting it back in a `finally`. `shops.currency` is
 * not one of the three columns the per-test reset restores, so the old shape
 * was one thrown error away from leaving the whole worker's shop — and its
 * visual baselines — charging in yen.
 *
 * Assertions land on the reports revenue figure and the settings price boxes
 * rather than the schedule. The schedule renders prices only on its public
 * branch, and a demo shop signs every visitor in as the demo owner, so even
 * a cookie-less context gets the staff board — which shows no price at all.
 */

async function chooseCurrency(page: Page, shopSlug: string, code: string) {
  await page.goto(`/shop/${shopSlug}/settings`);
  await openSettingsRow(page, "Units");
  await page.getByLabel(t("settings.main.units.currencyLabel"), { exact: true }).selectOption(code);
  await page.getByRole("button", { name: t("settings.main.units.submit") }).click();
}

async function setCurrency(page: Page, shopSlug: string, code: string) {
  await chooseCurrency(page, shopSlug, code);
  await expect(page.getByText(/Units saved/)).toBeVisible();
}

async function onboardShopWithNoMoney(page: Page, onboardForm: string, slug: string) {
  await page.goto(onboardForm);
  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("First Currency E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(slug);
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Nour Haddad");
  await page
    .locator('input[name="ownerEmail"]')
    .filter({ visible: true })
    .fill(`${slug}@example.com`);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
  await page.waitForURL(new RegExp(`/shop/${slug}$`));
}

/** The digits of the reports revenue headline, with symbol and separators stripped. */
async function reportedRevenueDigits(
  page: Page,
  shopSlug: string,
  symbol: string,
): Promise<number> {
  await page.goto(`/shop/${shopSlug}/reports`);
  const figure = page.getByText(new RegExp(`${symbol}[\\d,]+`)).first();
  await expect(figure).toBeVisible();
  const text = (await figure.textContent()) ?? "";
  return Number(text.replace(/[^\d]/g, ""));
}

test.describe("shop currency", () => {
  // Every test here mints its own shop, signs in as its owner, drives the
  // currency through settings and reads it back on reports — up to five full
  // page loads plus server-action writes, each with its own status-toast wait,
  // all inside the test's own budget. Measured idle at one worker before the
  // fixture was added: 7.8s, 9.2s, 5.9s. This override cannot mask a hang,
  // because a hang fails the 8s expect timeout inside it either way.
  test.setTimeout(60_000);

  /**
   * **The select keeps its own accessible name.** A warning about what
   * switching currency does was added beside it (issue #712) and briefly went
   * *inside* the `<Field>` — whose contract is a single control, so a second
   * child made it fall back to wrapping everything in the `<label>` and folded
   * the sentence into the select's accessible name. Every `getByLabel` in this
   * file timed out; nothing else in the suite noticed.
   */
  test("warns what changing the currency will do, without renaming the select", async ({
    page,
    privateShop,
  }) => {
    await page.goto(`/shop/${privateShop.slug}/settings`);
    await openSettingsRow(page, "Units");

    // The name is exactly the label, with nothing folded into it.
    await expect(
      page.getByLabel(t("settings.main.units.currencyLabel"), { exact: true }),
    ).toBeVisible();
    // A seeded shop has priced departures, so the warning is on screen — the
    // point being that it is beside the control, not part of it.
    await expect(page.getByText(/does not convert your prices/)).toBeVisible();
  });

  test("a shop that has taken money keeps its currency and is told why", async ({
    page,
    privateShop,
  }) => {
    await chooseCurrency(page, privateShop.slug, "eur");
    await expect(page.getByText(t("settings.main.notice.unitsCurrencyFixed"))).toBeVisible();
    await page.goto(`/shop/${privateShop.slug}/reports`);
    await expect(page.getByText(/\$[\d,]+/).first()).toBeVisible();
    await expect(page.getByText(/€\d/)).toHaveCount(0);
  });

  test("money follows the shop's currency instead of assuming dollars", async ({
    page,
    request,
    privateShop,
  }) => {
    await seedFacts(request, [{ name: "takeMoneyIn", currency: "eur" }], {
      slug: privateShop.slug,
    });
    await page.goto(`/shop/${privateShop.slug}/settings/rentals`);
    await expect(page.getByPlaceholder("€", { exact: true }).first()).toBeVisible();
    await expect(page.getByPlaceholder("$", { exact: true })).toHaveCount(0);
    await expect(page.getByText("$", { exact: true })).toHaveCount(0);

    await page.goto(`/shop/${privateShop.slug}/reports`);
    await expect(page.getByText(/€[\d,]+/).first()).toBeVisible();
    await expect(page.getByText(/\$\d/)).toHaveCount(0);
  });

  /**
   * JPY has no minor unit, so a stored 13000 is ¥13,000 while the same 13000
   * is €130.00: the yen rendering of the same stored revenue is exactly 100x
   * the euro one, whatever the seed's amounts are.
   */
  test("a zero-decimal currency is never divided by 100", async ({
    page,
    request,
    privateShop,
  }) => {
    await seedFacts(request, [{ name: "takeMoneyIn", currency: "eur" }], {
      slug: privateShop.slug,
    });
    const euros = await reportedRevenueDigits(page, privateShop.slug, "€");
    expect(euros).toBeGreaterThan(0);

    await seedFacts(request, [{ name: "takeMoneyIn", currency: "jpy" }], {
      slug: privateShop.slug,
    });
    await page.goto(`/shop/${privateShop.slug}/settings/rentals`);
    await expect(page.getByLabel(/Full set/).first()).toHaveValue(/^¥[\d,]+$/);

    expect(await reportedRevenueDigits(page, privateShop.slug, "¥")).toBe(euros * 100);
  });

  /**
   * A price typed under one currency keeps its number, not its value, while
   * the shop has taken no money and may still choose its currency.
   */
  test("switching currency re-denominates a price rather than converting it", async ({
    page,
    onboardForm,
  }) => {
    const slug = "first-currency";
    await onboardShopWithNoMoney(page, onboardForm, slug);
    await page.goto(`/shop/${slug}/settings/rentals`);
    await page.getByLabel(t("settings.main.rentals.fullSetLabel"), { exact: true }).fill("45");
    await page.getByRole("button", { name: t("settings.main.rentals.submit") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: t("settings.main.notice.rentalsSaved") }),
    ).toBeVisible();

    await setCurrency(page, slug, "eur");
    await page.goto(`/shop/${slug}/settings/rentals`);
    await expect(
      page.getByLabel(t("settings.main.rentals.fullSetLabel"), { exact: true }),
    ).toHaveValue("€45");
  });
});
