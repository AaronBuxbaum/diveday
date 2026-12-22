import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

export function deckReceipt(page: Page, name: string): Locator {
  return page.locator("[data-deck-receipt]").filter({ hasText: name });
}

export async function focusReceiptSoItStays(page: Page): Promise<void> {
  const receipt = page.locator('[data-deck-screen="receipt"]');
  await receipt.locator("[data-deck-receipt] button").first().focus();
  await expect(receipt).toBeVisible();
}
