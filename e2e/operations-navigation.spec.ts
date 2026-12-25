import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";

const staff = staffTranslator("en-US");

signedInAsOwner();

test("Courses leads with the catalog and keeps follow-up one tab away", async ({ page }) => {
  await page.goto("/shop/blue-mantis/courses");
  await expect(page.getByRole("heading", { level: 1, name: "Courses" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "PADI", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Follow-up", exact: true }).click();
  await expect(page).toHaveURL("/shop/blue-mantis/courses/follow-up");
  await expect(page.getByRole("heading", { level: 1, name: "Courses" })).toBeVisible();
  await expect(page.getByRole("heading", { name: staff("courses.ladder.heading") })).toBeVisible();
});

test("Safety and Reports figures remain readable beside the tablet sidebar", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  const doorHeights: Record<string, number[]> = {};
  for (const path of ["/shop/blue-mantis/safety", "/shop/blue-mantis/reports"]) {
    await page.goto(path);
    const figures = page.locator("dl").first();
    await expect(figures).toBeVisible();
    const values = figures.locator("dd > span, dd > a");
    expect(await values.count()).toBeGreaterThan(0);
    const measurements = await values.evaluateAll((elements) =>
      elements.map((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return {
          right: range.getBoundingClientRect().right,
          edge: element.getBoundingClientRect().right,
        };
      }),
    );
    for (const measurement of measurements)
      expect(measurement.right).toBeLessThanOrEqual(measurement.edge + 1);
    doorHeights[path] = await figures
      .locator("dd > a")
      .evaluateAll((links) => links.map((link) => link.getBoundingClientRect().height));
  }
  expect(doorHeights["/shop/blue-mantis/safety"]).not.toEqual([]);
  for (const height of Object.values(doorHeights).flat()) expect(height).toBeGreaterThanOrEqual(44);
});
