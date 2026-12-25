import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { offlineCopySaved, openDeckDetails } from "./deck-helpers";
import { expect, signedInAsOwner, test } from "./fixtures";
import { seededTripId } from "./trip-page-helpers";

signedInAsOwner();
const t = staffTranslator("en-US");
const title = "Two-Tank Reef — Molasses & French";

test("Details only folds its action links when their actual widths do not fit", async ({
  page,
}) => {
  const id = await seededTripId(page, "blue-mantis", title);
  await page.goto(`/shop/blue-mantis/trips/${id}?view=edit`);
  const plan = page.locator("#plan > summary");
  await expect(plan.locator(":scope > div > :nth-child(2)")).toHaveCSS("font-size", "16px");
  await expect(plan.getByText(t("trips.about.edit"), { exact: true })).toHaveCSS(
    "font-size",
    "16px",
  );
  const actions = page.locator("#about [data-overflow-actions]");
  await expect(actions).toBeVisible();
  for (const width of [1280, 820, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() =>
        actions.evaluate((root) => {
          const primary = root.firstElementChild;
          const rest = root.lastElementChild;
          if (!(primary instanceof HTMLElement) || !(rest instanceof HTMLElement)) {
            throw new Error("the overflow actions are missing a side");
          }
          const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0;
          const needed = primary.offsetWidth + gap + rest.scrollWidth > root.clientWidth;
          return needed === Boolean(root.querySelector(":scope > button"));
        }),
      )
      .toBe(true);
    const more = actions.getByRole("button", { name: t("trips.about.moreDoors"), exact: true });
    if (await more.count()) {
      await more.click();
      await expect(actions.getByRole("link", { name: t("trips.about.viewPublic") })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await expect(more).toBeFocused();
    } else {
      await expect(actions.getByRole("link", { name: t("trips.about.viewPublic") })).toBeVisible();
    }
    await expect(actions.locator('a[target="_blank"]')).toHaveCount(1);
  }
});

/** The seeded departure sent Home early from the Deck, then its Details page. */
async function sendSeededTripHomeEarly(page: Page, id: string): Promise<void> {
  const path = `/shop/blue-mantis/trips/${id}`;
  await page.goto(`${path}/manifest`);
  await offlineCopySaved(page);
  await openDeckDetails(page);
  const home = page
    .locator('form:has(input[name="stage"][value="home"])')
    .getByRole("button", { name: t("manifest.stage.tapHome"), exact: true });
  await home.click();
  await page.getByRole("button", { name: t("manifest.stage.homeConfirm"), exact: true }).click();
  await expect(home).toHaveAttribute("aria-pressed", "true");
  await page.goto(`${path}?view=edit`);
}

test("early Home locks the plan but leaves conservation correction available", async ({ page }) => {
  const id = await seededTripId(page, "blue-mantis", title);
  await page.goto(`/shop/blue-mantis/trips/${id}?view=edit`);
  await expect(page.locator("#plan > summary")).toBeVisible();
  await sendSeededTripHomeEarly(page, id);
  await expect(page.getByText(t("trips.notices.detailsFinished"), { exact: true })).toBeVisible();
  await expect(page.locator("#plan > summary")).toHaveCount(0);
  await expect(
    page
      .locator("#about-crew > summary")
      .getByText(t("trips.about.correctCrewRecord"), { exact: true }),
  ).toBeVisible();
  await expect(page.locator("#about-more")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  // Conservation is corrected under Wrapped up's More, which its hash opens.
  await page.goto(`/shop/blue-mantis/trips/${id}?phase=wrapped#conservation`);
  await expect(page.locator("#conservation-add > summary")).toBeVisible();
});

test("early Home leaves safety evidence correction available", async ({ page }) => {
  await sendSeededTripHomeEarly(page, await seededTripId(page, "blue-mantis", title));
  const safety = page.locator("#safety-record");
  await expect(safety.locator(":scope > summary > div > :nth-child(2)")).toHaveCSS(
    "font-size",
    "16px",
  );
  await expect(safety.getByText(t("trips.safetyRecord.correct"), { exact: true })).toHaveCSS(
    "font-size",
    "16px",
  );
  await safety.locator(":scope > summary").click();
  await safety.locator('[name="exceedsNoDecoLimits"]').check();
  await safety.getByRole("button", { name: t("trips.details.saveChanges"), exact: true }).click();
  await expect(
    safety.getByText(t("trips.safetyRecord.decompression"), { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    safety.getByText(t("trips.safetyRecord.decompression"), { exact: true }),
  ).toBeVisible();
});
