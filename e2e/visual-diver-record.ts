import type { Page } from "@playwright/test";

/**
 * One diver's record, found by search: the roster pages. Parks the pointer at (0,0) afterwards: at 390
 * the clicked row sits where the record's jump row lands, and its hover state looked selected.
 */
export async function openDiverProfile(page: Page, search: string, fullName: string) {
  await page.goto(`/shop/blue-mantis/divers?q=${search}`);
  await page.getByRole("link", { name: fullName, exact: true }).click();
  await page.getByRole("heading", { level: 1, name: fullName }).waitFor();
  await page.mouse.move(0, 0);
}
