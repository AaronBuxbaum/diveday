import { diverTranslator } from "../src/i18n/messages";
import { expect, READ_ONLY, test } from "./fixtures";

const diver = diverTranslator("en-US");

/** The list is the default; the month calendar sits behind one icon button (issue #4379). */
test("the month icon swaps the day strip for a calendar and back", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/s/blue-mantis");
  await expect(page.getByRole("region", { name: diver("schedule.monthCalendar") })).toHaveCount(0);
  await page.getByRole("link", { name: diver("schedule.monthView") }).click();
  await expect(page).toHaveURL(/view=month/);
  // It starts on this week, so no month is chosen, and the label names both months it draws.
  await expect(page).not.toHaveURL(/month=\d/);
  await expect(page.getByRole("region", { name: diver("schedule.monthNav") })).toContainText(
    /\w+\s–\s\w+/,
  );
  const calendar = page.getByRole("region", { name: diver("schedule.monthCalendar") });
  await expect(calendar).toBeVisible();
  await expect(calendar.getByRole("link").first()).toHaveAttribute("href", /^#day-/);
  await page.getByRole("link", { name: diver("schedule.listView") }).click();
  await expect(page).not.toHaveURL(/view=month/);
});
