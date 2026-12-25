import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openDiveLog } from "./deck-helpers";
import { factValue } from "./fact-values";
import { expect, makeActivitySafe, test } from "./fixtures";
import { openSettingsRow } from "./helpers";

const staff = staffTranslator("en-US");

async function setUnits(page: Page, slug: string, unit: "meters" | "feet") {
  await page.goto(`/shop/${slug}/settings`);
  await openSettingsRow(page, "Units");
  await page
    .getByLabel(staff("settings.main.units.depthLabel"), { exact: true })
    .selectOption(unit);
  await page.getByRole("button", { name: staff("settings.main.units.submit") }).click();
  await expect(page.getByText(/Units saved/)).toBeVisible();
}

async function openLog(page: Page, slug: string, tripId: string) {
  await expect(page).toHaveURL(new RegExp(`/shop/${slug}`));
  return openDiveLog(page, tripId);
}

for (const { unit, entered, meters } of [
  { unit: "feet", entered: "60.5", meters: 18.4404 },
  { unit: "meters", entered: "20.4", meters: 20.4 },
] as const) {
  test.describe(`recorded depth in ${unit}`, () => {
    test.use({ privateShopFacts: [{ name: "executedDepth", unit, meters }] });
    test("an unrelated edit preserves fractional executed depth", async ({ page, privateShop }) => {
      const { tripId } = factValue(privateShop.values, "executedDepth");
      const log = await openLog(page, privateShop.slug, tripId);
      await expect(log.getByLabel(/Maximum depth/)).toHaveValue(entered);
      await log.getByLabel("Visibility (optional)", { exact: true }).fill("Good");
      await log.getByRole("button", { name: staff("manifest.executedDive.save") }).click();
      await expect(log.getByText(staff("manifest.executedDive.saved"))).toBeVisible();
      await openDiveLog(page, tripId);
      await expect(log.locator('input[name="maxDepthMeters"]')).toHaveValue(String(meters));
      await expect(log.getByLabel("Visibility (optional)", { exact: true })).toHaveValue("Good");
    });
  });
}

test.describe("an open depth form", () => {
  test.use({ privateShopFacts: [{ name: "executedDepth", unit: "feet", meters: null }] });
  test("keeps its unit when another page changes preferences", async ({
    page,
    privateShop,
    context,
  }) => {
    const { tripId } = factValue(privateShop.values, "executedDepth");
    const log = await openLog(page, privateShop.slug, tripId);
    await log.getByLabel(/Maximum depth/).fill("60");
    const settings = makeActivitySafe(await context.newPage());
    await setUnits(settings, privateShop.slug, "meters");
    await log.getByRole("button", { name: staff("manifest.executedDive.save") }).click();
    await expect(log.getByText(staff("manifest.executedDive.saved"))).toBeVisible();
    await openDiveLog(page, tripId);
    await expect(log.locator('input[name="maxDepthMeters"]')).toHaveValue("18.288");
    await settings.close();
  });
});
