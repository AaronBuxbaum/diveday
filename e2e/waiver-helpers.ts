import { expect, type Locator, type Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { factValue } from "./fact-values";
import { diver, staff } from "./helpers";
import { openFirstRosterRowWith } from "./trip-page-helpers";

/**
 * Send a waiver to the first diver on the Trip roster (crew and wait-list excluded) and return the
 * Sign link their request carried.
 */
export async function sendWaiverForFirstDiver(page: Page): Promise<string> {
  const row = await openFirstRosterRowWith(page, "Send waiver");
  await row.getByRole("button", { name: "Send waiver", exact: true }).click();
  return waiverRequestLinkAfterSend(page, row);
}

/** Allow the fixed eight-second hold and the send to finish (ADR 20260906-before-you-ask). */
export const HELD_SEND_TIMEOUT_MS = 20_000;

/**
 * **The link a seat's waiver request carried**, after the caller tapped "Send waiver" on `row`. E2e
 * has no email provider, so the test door reads the link the email carries. Waits out the held send:
 * the door refuses a seat nobody has sent to.
 */
export async function waiverRequestLinkAfterSend(page: Page, row: Locator): Promise<string> {
  const outcome = page
    .locator("#roster")
    .filter({ visible: true })
    .getByRole("status")
    .filter({ hasText: "send email from this deployment" });
  await expect(outcome).toBeVisible({ timeout: HELD_SEND_TIMEOUT_MS });
  const id = (await row.getAttribute("id"))?.replace(/^booking-/, "");
  if (!id) throw new Error("the waiver send's row names no booking");
  const response = await page.request.post("/api/test/shop", {
    data: { facts: [{ name: "waiverRequestLink", bookingId: id }] },
  });
  if (!response.ok()) {
    throw new Error(`waiverRequestLink returned ${response.status()}: ${await response.text()}`);
  }
  return factValue((await response.json()).values, "waiverRequestLink").path;
}

/**
 * A clear signature lands back on the diver's checklist with the step done. `FlashParams` may already
 * have stripped `?saved=waiver`, so the checklist line is the proof.
 */
export async function expectSignedOnThread(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/ready\/[^/?]+(?:\?saved=waiver)?$/);
  await expect(
    page.getByText(diverTranslator("en-US")("ready.checklistDetail.waiver_done")),
  ).toBeVisible();
}

/** Read the link from the toast the diver-record copy button reports its outcome in. */
export async function waiverLinkFromToast(page: Page): Promise<string> {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await expect(page.getByRole("status")).toHaveText(/^(Copied|Try again)$/);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const path = copied.startsWith("http") ? new URL(copied).pathname : copied;
  if (!path.startsWith("/waivers/")) {
    throw new Error(`expected a /waivers/ bearer link on the clipboard, got ${copied}`);
  }
  return path;
}

/** Open a copied waiver link on this browser; it opens straight to its form. */
export async function openCopiedWaiverLink(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByLabel(diver("waiver.typeFullName"))).toBeVisible();
}

/** Open the "Mark signed on paper" form inside `scope` once React owns the trigger; a click before hydration is swallowed. */
export async function openPaperWaiverForm(scope: Page | Locator) {
  const trigger = scope.getByRole("button", {
    name: staff("shared.paperWaiver.markSignedOnPaper"),
  });
  await expect(trigger).toHaveAttribute("data-hydrated", "true");
  await trigger.click();
}
