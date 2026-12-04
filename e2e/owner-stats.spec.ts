import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAsOwner, test } from "./fixtures";

const staffCopy = staffTranslator("en-US");

/** **The owner's stats** read under the year's money on Reports. Read-only. */
test.describe("owner stats", () => {
  signedInAsOwner();

  test("an owner reads the year's four diver and waiver figures on Reports", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/shop/blue-mantis/reports?range=year");
    await expect(page.getByRole("heading", { level: 1, name: "Money" })).toBeVisible();
    const figures = page.getByRole("region", { name: staffCopy("stats.figuresLabel") });
    for (const key of [
      "stats.repeat.label",
      "stats.waivers.label",
      "stats.ready.label",
      "stats.medical.label",
    ] as const) {
      await expect(figures.getByText(staffCopy(key), { exact: true })).toBeVisible();
    }
  });
});
