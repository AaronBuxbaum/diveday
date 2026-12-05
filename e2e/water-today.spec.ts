import { diverTranslator } from "../src/i18n/messages";
import { expect, test } from "./fixtures";

const t = diverTranslator("en-US");

/**
 * The water today: a diver opens the list, picks Key Largo, and reads the
 * morning's numbers (the e2e fleet's fixture forecast), a listed shop's crew
 * record from yesterday, and that shop's boat with space, which books on the
 * shop's own trip page.
 */
test("a diver reads Key Largo's water and finds a boat with space", async ({ page }) => {
  await page.goto("/water");
  const list = page.getByRole("navigation", { name: t("waterToday.listLabel") });
  await expect(list.getByRole("link", { name: "Destin" })).toBeVisible();
  await list.getByRole("link", { name: "Key Largo" }).click();
  await page.waitForURL(/\/water\/key-largo$/);

  await expect(page.getByRole("heading", { level: 1, name: "Key Largo" })).toBeVisible();
  await expect(
    page.getByText(t("waterToday.windValue", { direction: "NE", speed: 9 })),
  ).toBeVisible();
  await expect(page.getByText("77°F")).toBeVisible();

  const reports = page.getByRole("region", { name: t("waterToday.reportsTitle") });
  await expect(reports.getByText("French Reef")).toBeVisible();
  await expect(
    reports.getByText(t("waterToday.reportBy", { shop: "Reef Line Divers" })),
  ).toBeVisible();

  const boats = page.getByRole("region", { name: t("waterToday.boatsTomorrow") });
  const book = boats.getByRole("link", { name: /Reef Line Divers/ }).first();
  await expect(book).toBeVisible();
  await book.click();
  await page.waitForURL(/\/s\/reef-line-divers\/trips\//);
});

test("an area with no shops still shows its numbers and no empty sections", async ({ page }) => {
  await page.goto("/water/destin");
  await expect(page.getByRole("heading", { level: 1, name: "Destin" })).toBeVisible();
  await expect(page.getByText(t("waterToday.noVerdict"))).toBeVisible();
  await expect(page.getByRole("region", { name: t("waterToday.reportsTitle") })).toHaveCount(0);
  await expect(page.getByRole("region", { name: t("waterToday.boatsTomorrow") })).toHaveCount(0);
});

test("an area that is not on the list is a 404", async ({ request }) => {
  const response = await request.get("/water/atlantis", { maxRedirects: 0 });
  expect(response.status()).toBe(404);
});
