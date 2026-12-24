import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, test } from "./fixtures";

const staff = staffTranslator("en-US");

const deskHoursInvalidCopy = staffTranslator("en-US")("settings.main.notice.deskHoursInvalid");

/**
 * **The desk is pinged when divers write in after hours** (D4, Aaron
 * 2026-10-09): the shop's desk hours under Settings → Messages, and each
 * staffer's own answer to the ping on their Email settings. Who gets pinged,
 * when, and what the email says are `src/features/messages/desk-pings.test.ts`; what is
 * pinned here is that both doors exist and save.
 *
 * Both write state the per-test reset does not restore (`shops.desk_*` and
 * `user_accounts.after_hours_ping`), so the tests that write take a shop of
 * their own (`privateShop`).
 */
const settingsFor = (shopSlug: string) => `/shop/${shopSlug}/settings`;
const emailFor = (shopSlug: string) => `/shop/${shopSlug}/me/email`;

test.describe("the after-hours ping, on a shop of the test's own", () => {
  test("an owner hears by default and can turn it off and back on", async ({
    page,
    privateShop,
  }) => {
    test.setTimeout(60_000);
    await page.goto(emailFor(privateShop.slug));
    const card = page.getByRole("region", { name: staff("emailSettings.afterHours.heading") });
    await expect(card.getByText(/outside desk hours, 8:00\s?AM to 6:00\s?PM/)).toBeVisible();
    await expect(card.getByRole("switch")).toBeChecked();

    // The whole label is the pointer target; the native input is visually clipped.
    await card.getByRole("switch").locator("..").filter({ visible: true }).click();
    await expect(card.getByRole("switch")).not.toBeChecked();
    // The Monday email beside it is its own answer, untouched.
    await expect(
      page.getByRole("region", { name: staff("emailSettings.digest.heading") }).getByRole("switch"),
    ).toBeChecked();

    await page.reload();
    await expect(card.getByRole("switch")).not.toBeChecked();
    await card.getByRole("switch").locator("..").filter({ visible: true }).click();
    await expect(card.getByRole("switch")).toBeChecked();
  });

  test("the shop sets its desk hours, and a closing before the opening is refused", async ({
    page,
    privateShop,
  }) => {
    test.setTimeout(60_000);
    // The fragment opens the row by itself (`AutoOpenDetails`).
    await page.goto(`${settingsFor(privateShop.slug)}#deskHours`);
    await expect(page.getByLabel(staff("settings.main.deskHours.opens"))).toBeVisible();
    await page.getByLabel(staff("settings.main.deskHours.opens")).fill("07:30");
    await page.getByLabel(staff("settings.main.deskHours.closes")).fill("17:00");
    await page.getByRole("button", { name: staff("settings.main.deskHours.submit") }).click();
    // The notice is the wait: the hub strips `?notice=` once it has said it.
    await expect(
      page.getByRole("status").filter({ hasText: staff("settings.main.notice.deskHoursSaved") }),
    ).toBeVisible();

    await page.getByLabel(staff("settings.main.deskHours.opens")).fill("19:00");
    await page.getByRole("button", { name: staff("settings.main.deskHours.submit") }).click();
    await expect(page.getByText(deskHoursInvalidCopy)).toBeVisible();

    // The staffer's own Email settings read the shop's hours back.
    await page.goto(emailFor(privateShop.slug));
    await expect(
      page
        .getByRole("region", { name: staff("emailSettings.afterHours.heading") })
        .getByText(/7:30\s?AM to 5:00\s?PM/),
    ).toBeVisible();
  });
});

test.describe("the after-hours ping for a staffer who is not an owner", () => {
  signedInAs("divemaster");

  test("is off by default", async ({ page }) => {
    await page.goto(emailFor("blue-mantis"));
    const card = page.getByRole("region", { name: staff("emailSettings.afterHours.heading") });
    await expect(card.getByRole("switch")).not.toBeChecked();
  });
});
