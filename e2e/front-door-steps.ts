import type { Page } from "@playwright/test";

/** Capture the group chat at its end and the walkthrough at its first, still frame. */
export async function openStillLanding(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.locator("[data-chat-end]").waitFor();
}

export async function measureHeading(page: Page) {
  return page.getByRole("heading", { level: 1 }).evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = [...range.getClientRects()].map((rect) => ({
      left: rect.left,
      right: rect.right,
    }));
    const viewport = document.documentElement.clientWidth;
    return {
      viewport,
      bounds: { left: bounds.left, right: bounds.right },
      lines,
      outsideViewport: lines.some((line) => line.left < -1 || line.right > viewport + 1),
    };
  });
}
