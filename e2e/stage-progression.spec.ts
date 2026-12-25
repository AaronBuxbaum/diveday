import { staffTranslator } from "../src/i18n/staff-messages";
import { offlineCopySaved, openDeckDetails } from "./deck-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import { seededTripId } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

signedInAsOwner();
test("the stage strip keeps repeat and backward taps available", async ({ page }, testInfo) => {
  const id = await seededTripId(page, "blue-mantis", "Two-Tank Reef — Molasses & French");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/shop/blue-mantis/trips/${id}/manifest`);
  await openDeckDetails(page);
  const strip = page.getByRole("region", { name: staff("manifest.stage.legend") });
  await expect(strip).toBeVisible();
  await offlineCopySaved(page);
  await strip.screenshot({ path: testInfo.outputPath("stage-phone.png") });
  const underway = strip.getByRole("button", { name: "Underway" });
  const surface = strip.getByRole("button", { name: "Surface" });
  const separator = underway.locator("..").locator(":scope > span[aria-hidden=true]");
  // A phone's five short words read left to right without arrows (phone polish).
  await expect(separator).toBeHidden();
  await underway.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(underway).toBeFocused();
  expect(await underway.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect(underway).toHaveCSS("outline-offset", "-3px");
  await expect(separator).toBeHidden();
  await strip.screenshot({ path: testInfo.outputPath("stage-focus-phone.png") });
  for (const button of [underway, surface, underway]) {
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 844 });
  await expect(separator).toBeVisible();
  await strip.screenshot({ path: testInfo.outputPath("stage-desktop.png") });
});

test.describe("Spanish phone stage labels", () => {
  test.use({ locale: "es-ES", viewport: { width: 390, height: 844 } });
  test("keeps the direction marks separate from the labels", async ({ page }, testInfo) => {
    const id = await seededTripId(page, "blue-mantis", "Two-Tank Reef — Molasses & French");
    await page.goto(`/shop/blue-mantis/trips/${id}/manifest`);
    await openDeckDetails(page, "es-ES");
    const strip = page.getByRole("region", { name: "Dónde está el barco" });
    await expect(strip).toBeVisible();
    await offlineCopySaved(page, "es-ES");
    const forms = strip.locator("form").filter({ has: page.locator('input[name="stage"]') });
    await expect(forms).toHaveCount(5);
    const clear = await forms.evaluateAll((rows) => {
      const labels = rows.flatMap((form) => {
        const label = form.querySelector<HTMLElement>("button span[aria-hidden=true]");
        return label ? [label.getBoundingClientRect()] : [];
      });
      const marks = rows.flatMap((form) => {
        const mark = form.querySelector<HTMLElement>(":scope > span[aria-hidden=true]");
        return mark ? [mark.getBoundingClientRect()] : [];
      });
      return labels.every((label) =>
        marks.every(
          (mark) =>
            label.right <= mark.left ||
            mark.right <= label.left ||
            label.bottom <= mark.top ||
            mark.bottom <= label.top,
        ),
      );
    });
    expect(clear).toBe(true);
    const allVisible = await forms.evaluateAll((rows) => {
      const track = rows[0]?.parentElement?.getBoundingClientRect();
      return (
        Boolean(track) &&
        rows.every((form) => {
          const button = form.querySelector<HTMLElement>("button");
          const label = form.querySelector<HTMLElement>("button span[aria-hidden=true]");
          if (!button || !label || !track) return false;
          const box = button.getBoundingClientRect();
          const text = label.getBoundingClientRect();
          return (
            box.left >= track.left &&
            box.right <= track.right &&
            text.left >= box.left &&
            text.right <= box.right
          );
        })
      );
    });
    if (!allVisible) {
      const geometry = await forms.evaluateAll((rows) =>
        rows.map((form) => {
          const button = form.querySelector<HTMLElement>("button");
          const label = form.querySelector<HTMLElement>("button span[aria-hidden=true]");
          const rect = (element: Element | null | undefined) => {
            const box = element?.getBoundingClientRect();
            return box ? { left: box.left, right: box.right } : null;
          };
          return {
            label: label?.textContent,
            text: rect(label),
            button: rect(button),
            track: rect(form.parentElement),
          };
        }),
      );
      throw new Error(`Stage label geometry: ${JSON.stringify(geometry)}`);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await strip.screenshot({ path: testInfo.outputPath("stage-es-phone.png") });
  });
});
