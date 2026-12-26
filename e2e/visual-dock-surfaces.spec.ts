/**
 * Visual captures: the dock's three surfaces (glossary: Boat tag, Dock Board,
 * Morning Report). The board is photographed at a lobby TV's 1920 × 1080.
 * One theme.
 */

import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, capturePrint, installVisualBuildGuard } from "./visual-harness";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

installVisualBuildGuard();
signedInAsOwner();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use(VISUAL_STEP_BOUNDS);

test.describe("light mode — dock surfaces", () => {
  test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 } });

  test("the Morning Report", async ({ page }) => {
    await page.goto("/s/blue-mantis/conditions");
    await expect(page.getByRole("heading", { name: "Morning Report" })).toBeVisible();
    await capture(page, "morning-report", "light");
  });

  test("the boat tags print one A6 sheet per boat", async ({ page }) => {
    await page.goto("/shop/blue-mantis/print/boat-tags");
    await expect(page.locator(".paper-sheet").first()).toBeVisible();
    await capturePrint(page, "paper-boat-tags");
  });

  test("the Dock Board, made in Settings, on a lobby TV", async ({ page }) => {
    await page.goto("/shop/blue-mantis/settings/dock-board");
    await page.getByRole("button", { name: /Make a (new|board) link/ }).click();
    const open = page.getByRole("link", { name: staff("dock.boardOpen") });
    await expect(open).toBeVisible();
    await capture(page, "dock-board-settings", "light");
    const href = await open.getAttribute("href");
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(new URL(href ?? "", "http://localhost").pathname);
    await expect(page.getByRole("heading", { name: diver("dockBoard.title") })).toBeVisible();
    await capture(page, "dock-board-wall", "light");
  });
});
