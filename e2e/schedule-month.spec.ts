import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAsOwner, test } from "./fixtures";

signedInAsOwner();

const staff = staffTranslator("en-US");

/** The month, reached from the Schedule views: each day's boats, a day opening every boat. */
test("the Month view draws the month and a day opens every boat", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/shop/blue-mantis/schedule/board");
  await page.getByRole("link", { name: staff("schedule.views.month"), exact: true }).click();
  await expect(page).toHaveURL(/\/schedule\/month\?month=\d{4}-\d{2}/);
  const month = page.getByRole("region", { name: staff("schedule.month.ariaLabel") });
  await expect(month).toBeVisible();
  await page.getByRole("link", { name: staff("schedule.month.next") }).click();
  await expect(page).toHaveURL(/month=\d{4}-\d{2}/);
  await page.goto("/shop/blue-mantis/schedule/month");
  await month
    .getByRole("link", { name: /, every boat$/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/schedule\/boats\?date=\d{4}-\d{2}-\d{2}/);
});
