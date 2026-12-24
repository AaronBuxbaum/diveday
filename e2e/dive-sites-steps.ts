import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openIfClosed } from "./dom-helpers";
import { expect } from "./fixtures";

const staffCopy = staffTranslator("en-US");

export async function waitForCatalogControl(page: Page): Promise<void> {
  const views = page.getByRole("navigation", { name: staffCopy("diveSites.list.viewsLabel") });
  // This track's layout can change during a click: wait for its measured pill first.
  await expect(views.locator(':scope > span[aria-hidden="true"]')).toHaveCSS("opacity", "1");
}

/** Open one of the briefing's closed sections; closed rows still post with Save. */
export const section = (page: Page, id: string) =>
  // Visible only: a page a save navigated away from can stay mounted, hidden, in Activity.
  page.locator(`details#briefing-${id}`).filter({ visible: true });
export const openSection = (page: Page, id: string) => openIfClosed(section(page, id));
