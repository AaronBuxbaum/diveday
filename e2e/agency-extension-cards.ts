import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect } from "./fixtures";
import { openDiverFileGroup } from "./helpers";

const SHOP = "blue-mantis";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

/** A new diver with a pending SSI card, made on the diver pages; the page is on their record after. */
export async function diverWithPendingSsiCard(page: Page, prefix: string) {
  const stamp = Date.now();
  const name = `${prefix} Realext${stamp}`;
  await page.goto(`/shop/${SHOP}/divers`);
  await page.getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") }).fill(name);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();
  await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);
  await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill("1990-04-12");
  await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
  await expect(page.getByRole("status")).toContainText(staff("divers.notices.personSaved"));
  const group = await openDiverFileGroup(page, "Certification records");
  await group.getByText(staff("divers.certifications.addCard"), { exact: true }).click();
  const form = page
    .locator("form", {
      has: page.getByRole("button", {
        name: staff("divers.certifications.captureForReview"),
        exact: true,
      }),
    })
    .filter({ visible: true });
  await form.locator('select[name="agency"]').selectOption("ssi");
  await form.locator('select[name="certification"]').selectOption("level:open_water");
  const cardNumber = `SSI-${stamp}`;
  await form.getByLabel(staff("divers.certifications.cardNumber")).fill(cardNumber);
  await form
    .getByRole("button", { name: staff("divers.certifications.captureForReview"), exact: true })
    .click();
  const cards = await openDiverFileGroup(page, "Certification records");
  await expect(cards.getByRole("button", { name: "Check with SSI" })).toBeVisible();
  return { name, cardNumber, cards };
}

/**
 * A new diver born 12 April 1990 with a pending Open Water card from this
 * agency, made on the diver pages; the page is on their record after.
 */
export async function diverWithPendingCard(page: Page, agency: string, cardNumber: string) {
  const name = `${agency.toUpperCase()} Realext${Date.now()}`;
  await page.goto(`/shop/${SHOP}/divers`);
  await page.getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") }).fill(name);
  await page.getByRole("button", { name: "Add diver", exact: true }).click();
  await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);
  await page.getByLabel(staff("divers.header.dateOfBirthLabel")).fill("1990-04-12");
  await page.getByRole("button", { name: staff("divers.header.saveDetails") }).click();
  await expect(page.getByRole("status")).toContainText(staff("divers.notices.personSaved"));
  const group = await openDiverFileGroup(page, "Certification records");
  await group.getByText(staff("divers.certifications.addCard"), { exact: true }).click();
  const form = page
    .locator("form", {
      has: page.getByRole("button", {
        name: staff("divers.certifications.captureForReview"),
        exact: true,
      }),
    })
    .filter({ visible: true });
  await form.locator('select[name="agency"]').selectOption(agency);
  await form.locator('select[name="certification"]').selectOption("level:open_water");
  await form.getByLabel(staff("divers.certifications.cardNumber")).fill(cardNumber);
  await form
    .getByRole("button", { name: staff("divers.certifications.captureForReview"), exact: true })
    .click();
  const cards = await openDiverFileGroup(page, "Certification records");
  return { name, cards };
}

/**
 * A pending PADI Open Water card on a new diver's record. The seeded demo
 * runs the PADI checks (`shops.padi_checks_enabled`), so the card offers one.
 */
export async function diverWithPendingPadiCard(page: Page) {
  const cardNumber = `1506AB${String(Date.now()).slice(-4)}`;
  const { name, cards } = await diverWithPendingCard(page, "padi", cardNumber);
  await expect(
    cards.getByRole("button", { name: diver("fallback.cardCheck.checkWithPadi") }),
  ).toBeVisible();
  return { name, cardNumber, cards };
}
