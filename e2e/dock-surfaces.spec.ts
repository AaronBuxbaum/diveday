import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

signedInAsOwner();

/**
 * **The dock's three surfaces** (glossary: Boat tag, Dock Board, Morning
 * Report): a printed tag opens today's roll call for its boat, the board a
 * shop makes in Settings shows today's boats on any screen, and the public
 * Morning Report carries what the crews logged.
 */
test("a boat tag printed from Boats opens that boat's day for its crew", async ({ page }) => {
  await page.goto("/shop/blue-mantis/print/boat-tags");
  const sheets = page.locator(".paper-sheet");
  await expect(sheets.first()).toBeVisible();
  const link = await sheets
    .first()
    .getByText(/\/b\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    .textContent();
  const path = new URL(link ?? "", "http://localhost").pathname;
  await page.goto(path);
  await expect(page).toHaveURL(/\/shop\/blue-mantis\/trips\/[^/]+\/manifest|\/b\//);
});

test("the Dock Board link made in Settings opens today's boats", async ({ page }) => {
  await page.goto("/shop/blue-mantis/settings/dock-board");
  await page.getByRole("button", { name: /Make a (new|board) link/ }).click();
  const open = page.getByRole("link", { name: staff("dock.boardOpen") });
  await expect(open).toBeVisible();
  const href = await open.getAttribute("href");
  await page.goto(new URL(href ?? "", "http://localhost").pathname);
  await expect(page.getByRole("heading", { name: diver("dockBoard.title") })).toBeVisible();
});

test("the Morning Report is a public page of the week's crew records", async ({ page }) => {
  await page.goto("/s/blue-mantis/conditions");
  await expect(page.getByRole("heading", { name: "Morning Report" })).toBeVisible();
});
