import { expect, type Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import type { AgencyPages } from "./agency-pages";
import { e2eNow } from "./helpers";
import { rosterRow } from "./roster-helpers";
import { openNewGuestForm } from "./trip-page-helpers";

const staff = staffTranslator("en-US");
const EXTENSION_REPLY_MS = 20_000;

async function certifiedStudent(page: Page) {
  const stamp = e2eNow().getTime();
  const student = `Lena Ortiz${stamp}`;
  const email = `lena-${stamp}@example.com`;
  await openNewGuestForm(page);
  await page.getByLabel("Full name").fill(student);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
  const row = await rosterRow(page, student);
  await row.getByText(staff("trips.roster.certifyDiver"), { exact: true }).click();
  await row.getByRole("button", { name: staff("trips.roster.certifyConfirm") }).click();
  return { row, lastName: `Ortiz${stamp}`, email };
}

export async function processStudent(
  page: Page,
  agencyPages: AgencyPages,
  {
    agency,
    signIn,
    submitPath,
  }: { agency: "padi" | "ssi"; signIn: () => void; submitPath: string },
) {
  const { row, lastName, email } = await certifiedStudent(page);
  const name = agency.toUpperCase();
  const markSent = row.getByRole("button", { name: `Mark sent to ${name}` });
  await expect(markSent).toBeVisible();

  const start = row.getByRole("button", { name: `Process with ${name}` });
  const signedOut = page.context().waitForEvent("page");
  await start.click();
  await expect(row.getByText(staff(`trips.roster.processSignedOut.${agency}`))).toBeVisible({
    timeout: EXTENSION_REPLY_MS,
  });
  await expect((await signedOut).locator('input[type="password"]')).toHaveValue("");
  expect(agencyPages.typedIntoSignIn).toEqual([]);

  signIn();
  const opened = page.context().waitForEvent("page");
  await start.click();
  const portal = await opened;
  await expect(row.getByText(staff(`trips.roster.processOpened.${agency}`))).toBeVisible({
    timeout: EXTENSION_REPLY_MS,
  });
  await portal.getByRole("button", { name: "Add Student" }).click();
  await expect(portal.locator("#first")).toHaveValue("Lena");
  await expect(portal.locator("#last")).toHaveValue(lastName);
  await expect(portal.locator("#mail")).toHaveValue(email);
  await expect(portal.locator("#dob")).toHaveValue("");
  await expect(portal.locator("#search")).toHaveValue("");
  expect(agencyPages.requests.filter((request) => request.includes(submitPath))).toEqual([]);

  await portal.close();
  await expect(markSent).toBeFocused();
  await expect(row.getByText(new RegExp(`^Processed with ${name} ·`))).toHaveCount(0);
}
