import { staffTranslator } from "../src/i18n/staff-messages";
import { formatMoneyCents } from "../src/lib/time/format";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { openRosterDetails, rosterRow } from "./roster-helpers";

const t = staffTranslator("en-US");

test.describe("recorded collection statements", () => {
  test.use({ privateShopFacts: ["collectionBilling"], privateShopDemo: false });
  // story: PAY-07
  test("shows original-rate credits in a shop whose one currency is not dollars", async ({
    page,
    privateShop,
  }) => {
    const fact = factValue(privateShop.values, "collectionBilling");
    const money = (cents: number) => formatMoneyCents(cents, fact.currency, "en-US");
    await page.goto(`/shop/${privateShop.slug}/settings/billing`);
    await expect(page.getByRole("heading", { name: t("billing.plan.heading") })).toBeVisible();
    await expect(page.getByText(money(fact.currentCents), { exact: true })).toBeVisible();
    expect(
      await page
        .getByText(money(fact.currentCents), { exact: true })
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
    ).toBeGreaterThanOrEqual(16);
    await expect(page.getByText(t("billing.plan.refundCredit"), { exact: true })).toBeVisible();
    await expect(page.getByText(money(fact.priorCreditCents), { exact: true })).toHaveCount(2);
    await page.reload();
    await expect(page.getByText(t("billing.plan.refundCredit"), { exact: true })).toBeVisible();
  });
});

test.describe("Stripe deposit with external balance", () => {
  test.use({ privateShopFacts: ["mixedDeposit"] });
  // story: PAY-07
  test("records only the new money and preserves the online payment on repeated Update", async ({
    page,
    privateShop,
  }) => {
    const fact = factValue(privateShop.values, "mixedDeposit");
    await page.goto(`/shop/${privateShop.slug}/trips/${fact.tripId}`);
    const row = await rosterRow(page, fact.name);
    await openRosterDetails(row);
    await expect(
      row.getByRole("combobox", { name: t("trips.roster.paymentStatusLabel") }),
    ).toHaveValue("deposit_paid");
    await row
      .getByRole("combobox", { name: t("trips.roster.paymentStatusLabel") })
      .selectOption("paid");
    const amountBox = await row.getByLabel(t("trips.roster.paymentAmountLabel")).boundingBox();
    const methodBox = await row
      .getByRole("radio", { name: t("trips.roster.paymentMethodCash"), exact: true })
      .locator("xpath=ancestor::label")
      .boundingBox();
    expect(amountBox).not.toBeNull();
    expect(methodBox).not.toBeNull();
    expect(Math.abs((amountBox?.y ?? 0) - (methodBox?.y ?? 0))).toBeLessThanOrEqual(1);
    await row.getByLabel(t("trips.roster.paymentAmountLabel")).focus();
    await page.keyboard.press("Tab");
    const cash = row.getByRole("radio", { name: t("trips.roster.paymentMethodCash"), exact: true });
    await expect(cash).toBeFocused();
    expect(
      await cash
        .locator("xpath=ancestor::label")
        .evaluate((element) => Number.parseFloat(getComputedStyle(element).outlineWidth)),
    ).toBeGreaterThanOrEqual(2);
    await row.getByLabel(t("trips.roster.paymentAmountLabel")).fill("70");
    await row
      .getByRole("radio", { name: t("trips.roster.paymentMethodCash"), exact: true })
      .check();
    await row.getByRole("button", { name: t("trips.roster.paymentUpdate"), exact: true }).click();
    await page.waitForURL(/notice=payment/);
    await openRosterDetails(row);
    await expect(
      row.getByText(t("trips.roster.paymentSourceMixed"), { exact: false }),
    ).toBeVisible();
    await row.getByRole("button", { name: t("trips.roster.paymentUpdate"), exact: true }).click();
    await page.waitForURL(/notice=payment/);
    await expect(
      row.getByText(t("trips.roster.paymentSourceMixed"), { exact: false }),
    ).toBeVisible();
  });
});

test.describe("external partial returns", () => {
  test.use({ privateShopFacts: ["mixedCashReceipt"] });
  test("records only cash actually returned and keeps the online deposit", async ({
    page,
    privateShop,
  }) => {
    const fact = factValue(privateShop.values, "mixedCashReceipt");
    await page.goto(`/shop/${privateShop.slug}/trips/${fact.tripId}`);
    const row = await rosterRow(page, fact.name);
    await openRosterDetails(row);
    const status = row.getByRole("combobox", { name: t("trips.roster.paymentStatusLabel") });
    await status.selectOption("refunded");
    await row.getByLabel(t("trips.roster.paymentRefundAmountLabel")).fill("30");
    await row.getByRole("button", { name: t("trips.roster.paymentUpdate"), exact: true }).click();
    await page.waitForURL(/notice=payment/);
    await expect(status).toHaveValue("partly_refunded");
    await expect(
      row.getByText(t("trips.roster.paymentSourceMixed"), { exact: false }),
    ).toBeVisible();
    await page.reload();
    await rosterRow(page, fact.name);
    await openRosterDetails(row);
    await expect(status).toHaveValue("partly_refunded");
  });
});

test.describe("cash receipt after a partial return", () => {
  test.use({ privateShopFacts: ["cashReceipt"] });
  test("adds only new cash without erasing money still held", async ({ page, privateShop }) => {
    const fact = factValue(privateShop.values, "cashReceipt");
    await page.goto(`/shop/${privateShop.slug}/trips/${fact.tripId}`);
    const row = await rosterRow(page, fact.name);
    await openRosterDetails(row);
    const status = row.getByRole("combobox", { name: t("trips.roster.paymentStatusLabel") });
    await status.selectOption("refunded");
    await row.getByLabel(t("trips.roster.paymentRefundAmountLabel")).fill("30");
    await row.getByRole("button", { name: t("trips.roster.paymentUpdate"), exact: true }).click();
    await page.waitForURL(/notice=payment/);
    await expect(status).toHaveValue("partly_refunded");
    await status.selectOption("paid");
    const amount = row.getByLabel(t("trips.roster.paymentAmountLabel"));
    await expect(amount).toBeEmpty();
    await amount.fill("30");
    await row
      .getByRole("radio", { name: t("trips.roster.paymentMethodCash"), exact: true })
      .check();
    await row.getByRole("button", { name: t("trips.roster.paymentUpdate"), exact: true }).click();
    await page.waitForURL(/notice=payment/);
    await expect(status).toHaveValue("paid");
    await expect(
      row.getByText(formatMoneyCents(12_000, "usd", "en-US"), { exact: false }),
    ).toBeVisible();
  });
});
