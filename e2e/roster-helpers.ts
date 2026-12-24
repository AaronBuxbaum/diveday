import { expect, type Locator, type Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { escapeRegExp, openIfClosed } from "./dom-helpers";

/**
 * **A diver's row in a departure's roster ledger**, scoped to the ledger: a diver with no fit on
 * file is also named in "Sizes still missing", and a page-wide match is a strict-mode violation.
 */
export async function openGuestFolio(page: Page, diverName: string): Promise<void> {
  // A departure with nobody booked draws its roster empty, and so invisible.
  await expect(
    page.locator("#roster").filter({ visible: true }).or(page.locator("#roster:not(:has(li))")),
  ).toHaveCount(1);
  const folios = page.locator("[data-guest-folios]").filter({ visible: true });
  if (!(await folios.count())) return;
  await unfoldGuestGroups(folios);
  const name = guestOpenButton(page, folios, diverName);
  // A caller may be asserting that a cancelled or moved person is absent.
  if ((await name.count()) === 0) return;
  if ((await name.getAttribute("aria-expanded")) !== "true") await name.click();
  await expect(name).toHaveAttribute("aria-expanded", "true");
}

/** The fix list folds everyone fine into one line; open every fold. */
export async function unfoldGuestGroups(folios: Locator): Promise<void> {
  const folded = folios.locator('button[data-fix-fold][aria-expanded="false"]');
  while (await folded.count()) await folded.first().click();
}

/** The button that opens a guest in place, found by the name it labels. */
export function guestOpenButton(page: Page, folios: Locator, diverName: string): Locator {
  return folios.locator("button[data-guest-open]").filter({
    has: page.locator('span[id^="guest-name-"]', {
      hasText: new RegExp(`^${escapeRegExp(diverName)}$`),
    }),
  });
}

export async function rosterRow(page: Page, diverName: string): Promise<Locator> {
  await openGuestFolio(page, diverName);
  const folios = page.locator("[data-guest-folios]").filter({ visible: true });
  const name = (await folios.count()) ? guestOpenButton(page, folios, diverName) : null;
  const bookingId =
    name && (await name.count()) ? await name.getAttribute("data-guest-open") : null;
  if (bookingId) {
    const row = page.locator(`#roster li[id="booking-${bookingId}"]`);
    return row;
  }
  return page.locator('#roster li[id^="booking-"]').filter({ hasText: diverName });
}

/** The booking operations are the opened guest's More menu (`guestAction`); this opens the guest. */
export async function openBookingActions(row: Locator): Promise<void> {
  await openRosterDetails(row);
}

export async function openRosterDetails(row: Locator): Promise<void> {
  // The row's own disclosure, by its mark: the desk's "Not here" door is also a direct `<details>`.
  const disclosure = row
    .locator(":scope > details")
    .filter({ has: row.page().locator('summary[aria-label^="Details for "]') });
  if (await disclosure.count()) await openIfClosed(disclosure);
  // The opened guest's private details: a flagged medical answer, a held
  // seat's matched record.
  const privateDetails = row.locator("[data-opened-guest] details.group\\/private");
  if (await privateDetails.count()) await openIfClosed(privateDetails.first());
}

/** Open the opened guest's More menu, beside Close. Returns its panel. */
export async function openGuestMenu(row: Locator): Promise<Locator> {
  const menu = row.locator("[data-guest-more]");
  const trigger = menu.locator("button[aria-expanded]").first();
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  const panel = menu.locator("[data-more-menu-panel]");
  await expect(panel).toBeVisible();
  return panel;
}

/** Where the opened guest's "Open guest profile" row goes; the menu is closed again after. */
export async function guestProfileHref(row: Locator): Promise<string | null> {
  const panel = await openGuestMenu(row);
  const href = await panel
    .getByRole("link", { name: staffTranslator("en-US")("trips.folio.openProfile"), exact: true })
    .getAttribute("href");
  await row.page().keyboard.press("Escape");
  await expect(panel).toBeHidden();
  return href;
}

/** One row of the opened guest's facts list, by its label; its word opens the form under it. */
export function guestFact(row: Locator, label: string | RegExp): Locator {
  return row.locator("details").filter({
    has: row.page().locator(":scope > summary[data-guest-fact]", { hasText: label }),
  });
}

/**
 * Choose one of the guest's More rows by name: a link follows; a row that asks a question opens its
 * sheet. On a row with no menu (a finished departure) it is the control itself.
 */
export async function guestAction(row: Locator, name: string): Promise<void> {
  if ((await row.locator("[data-guest-more]").count()) === 0) {
    await row.getByText(name, { exact: true }).first().click();
    return;
  }
  const panel = await openGuestMenu(row);
  await panel
    .locator("a, button")
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .click();
}

/**
 * Open a Trip roster card's private-notes disclosure. Checked before clicking: adding a note does not
 * navigate, so the disclosure is still open when a spec comes back to delete one.
 */
export async function openRosterNotes(row: Locator): Promise<void> {
  await openRosterDetails(row);
  await openIfClosed(
    row.locator("details").filter({
      has: row.page().locator(":scope > summary", {
        hasText: /Private notes/,
      }),
    }),
  );
}
