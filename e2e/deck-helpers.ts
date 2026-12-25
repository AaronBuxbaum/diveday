import { expect, type Locator, type Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { escapeRegExp, openIfClosed } from "./dom-helpers";
import { offlineStorageAnswered } from "./offline-storage-answer";

/** One person open on the Deck, by name; a no-op when they are already there. */
export async function openDeckPerson(page: Page, name: string, locale = "en-US"): Promise<void> {
  const t = staffTranslator(locale);
  const person = page.locator('[data-deck-screen="person"]').filter({ visible: true });
  if (await person.getByRole("heading", { name, exact: true }).count()) return;
  await page.getByRole("button", { name: t("manifest.deck.find"), exact: true }).click();
  await page.locator("#deck-flow ul").getByRole("button", { name, exact: true }).click();
  await expect(person.getByRole("heading", { name, exact: true })).toBeVisible();
}

/** **One dive's log, where it is written**: the Trip page, On the water. Opens and returns its form. */
export async function openDiveLog(page: Page, tripId: string, dive = 1): Promise<Locator> {
  const slug = new URL(page.url()).pathname.split("/")[2];
  await page.goto(`/shop/${slug}/trips/${tripId}?phase=water`);
  await page
    .locator("summary")
    .filter({ hasText: `Dive ${dive}` })
    .click();
  return page.locator("form").filter({ hasText: `Dive ${dive}` });
}

export async function openDeckDetails(page: Page, locale = "en-US"): Promise<void> {
  const t = staffTranslator(locale);
  const details = page
    .locator("[data-deck-screen]")
    .filter({ visible: true })
    .locator("details")
    .filter({
      has: page.locator(":scope > summary", {
        hasText: new RegExp(`^${escapeRegExp(t("manifest.deck.details"))}$`),
      }),
    })
    .last();
  await openIfClosed(details);
}

/** The one person's row a Deck screen has open; guest and crew rows keep their own ids. */
export function personPanel(page: Page): Locator {
  return page
    .locator("li[id^='offline-roll-call-'], #offline-crew-roll-call > li")
    .filter({ visible: true });
}

export async function manifestRow(page: Page, name: string, locale = "en-US"): Promise<Locator> {
  const t = staffTranslator(locale);
  await openDeckPerson(page, name, locale);
  const row = personPanel(page).filter({
    has: page.getByRole("heading", { name, exact: true }),
  });
  if (!(await row.isVisible())) {
    await page.getByRole("button", { name: t("manifest.deck.exception"), exact: true }).click();
  }
  await expect(row).toBeVisible();
  return row;
}

/**
 * Wait until the manifest's offline copy has been saved in the background, read off the freshness
 * pill, which rides the summary line rather than the collapsed "On this phone" group.
 */
export async function offlineCopySaved(page: Page, locale = "en-US"): Promise<void> {
  const t = staffTranslator(locale);
  const labels = (["freshnessCurrent", "freshnessAging", "freshnessStale"] as const).map((key) =>
    t(`trips.offlineManifestManager.${key}`),
  );
  await expect(page.locator("[data-offline-copy]")).toContainText(
    new RegExp(`(?:${labels.map(escapeRegExp).join("|")})`),
  );
  await offlineStorageAnswered(page);
}

/** Open the manifest's boat check, which rests as one line counting what is checked. */
export async function openBoatCheck(page: Page): Promise<void> {
  if (await page.locator("[data-deck-screen]").count()) await openDeckDetails(page);
  await openIfClosed(
    page
      .locator("details")
      .filter({ has: page.locator("#pre-departure-check-heading") })
      .first(),
  );
}

/** Open the manifest's "On this phone" group — offline detail, push, toggles. */
export async function openOnThisPhone(page: Page, locale = "en-US"): Promise<void> {
  await expect(page.locator("[data-deck-screen]").filter({ visible: true })).toBeVisible();
  await openDeckDetails(page, locale);
  await openIfClosed(
    page
      .locator("#offline-heading")
      .filter({ visible: true })
      .locator("xpath=ancestor::details[1]"),
  );
}

/** Open what a roll-call row keeps folded: the contact facts, and the step that records "not back aboard". */
export async function openManifestPerson(row: Locator): Promise<void> {
  await openIfClosed(row.locator("details").first());
  const exception = row.locator("details[data-roll-call-exception]");
  if (await exception.count()) await openIfClosed(exception);
}
