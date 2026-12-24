import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";

const diver = diverTranslator("en-US");

const staff = staffTranslator("en-US");

test.use({ privateShopFacts: ["boatPhoto"] });

test("a boat photo reaches public pages and can be removed", async ({ page, privateShop }) => {
  test.setTimeout(60_000);
  const { boat, trip } = factValue(privateShop.values, "boatPhoto");

  await page.goto(`/s/${privateShop.slug}`);
  const shelfPhoto = page.getByRole("button", { name: boat.name, exact: true }).locator("img");
  await expect(shelfPhoto).toBeVisible();
  await shelfPhoto.scrollIntoViewIfNeeded();
  await expect
    .poll(() => shelfPhoto.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);

  await page.goto(`/s/${privateShop.slug}/trips/${trip.id}`);
  const tripPhoto = page.getByRole("button", { name: boat.name, exact: true }).locator("img");
  await expect(tripPhoto).toBeVisible();
  await tripPhoto.scrollIntoViewIfNeeded();
  await expect
    .poll(() => tripPhoto.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  const day = page.getByText(diverTranslator("en-US")("trip.theDay"), { exact: true });
  await expect(day).toBeVisible();
  expect((await tripPhoto.boundingBox())?.y).toBeGreaterThan((await day.boundingBox())?.y ?? 0);

  await page.goto(`/shop/${privateShop.slug}/boats`);
  const row = page.locator(`#boat-${boat.id}`);
  await row.locator("summary").click();
  await expect(row.locator('img[alt=""]')).toBeVisible();
  // This fleet intentionally has no media credentials. The real upload reports
  // that failure beside the boat and keeps the photo that was already saved.
  await row.getByLabel(staff("boats.photoLabel")).setInputFiles("public/icon-512.png");
  const failedSave = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().includes("/boats"),
  );
  await row.getByRole("button", { name: staff("boats.submit") }).click();
  expect((await failedSave).headers()["x-action-redirect"]).toContain("notice=boat-photo-invalid");
  await expect(page.getByText(staff("boats.boatPhotoInvalid"))).toBeVisible();
  await expect(row.locator('img[alt=""]')).toBeVisible();
  await row.getByText(staff("boats.removePhoto"), { exact: true }).click();
  await expect(row.getByRole("checkbox", { name: staff("boats.removePhoto") })).toBeChecked();
  const removed = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().includes("/boats"),
  );
  await row.getByRole("button", { name: staff("boats.submit") }).click();
  expect((await removed).headers()["x-action-redirect"]).toContain("notice=boat-updated");
  await expect(page.getByText(staff("boats.boatUpdated"))).toBeVisible();
  await page.goto(`/s/${privateShop.slug}`);
  await expect(page.getByRole("heading", { name: diver("schedule.boatsHeading") })).toBeVisible();
  await expect(page.getByRole("button", { name: boat.name, exact: true })).toHaveCount(0);
});
